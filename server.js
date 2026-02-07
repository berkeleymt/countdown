const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const pdfParse = require('pdf-parse');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const upload = multer({ storage: multer.memoryStorage() });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

let questions = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));

const games = new Map();

function generateCode() {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

function createGame() {
  const code = generateCode();
  const game = {
    code,
    host: null,
    players: new Map(),
    currentQuestion: -1,
    phase: 'lobby', // lobby | question | leaderboard | ended
    defaultTime: 60,
    questionTimes: {},
    answers: new Map(),
    timer: null,
    timeLeft: 0,
    questions: [...questions],
  };
  games.set(code, game);
  return game;
}

function getLeaderboard(game) {
  return Array.from(game.players.values())
    .map(p => ({ name: p.name, score: p.score }))
    .sort((a, b) => b.score - a.score);
}

function getTimeForQuestion(game, qIndex) {
  return game.questionTimes[qIndex] ?? game.defaultTime;
}

function startTimer(game) {
  const time = getTimeForQuestion(game, game.currentQuestion);
  game.timeLeft = time;
  io.to(game.code).emit('timer', { timeLeft: game.timeLeft, total: time });

  if (game.timer) clearInterval(game.timer);
  game.timer = setInterval(() => {
    game.timeLeft--;
    io.to(game.code).emit('timer', { timeLeft: game.timeLeft, total: time });
    if (game.timeLeft <= 0) {
      clearInterval(game.timer);
      game.timer = null;
      endQuestion(game);
    }
  }, 1000);
}

function endQuestion(game) {
  if (game.timer) { clearInterval(game.timer); game.timer = null; }
  game.phase = 'leaderboard';
  const correct = game.questions[game.currentQuestion]?.answer;
  io.to(game.code).emit('show-leaderboard', {
    leaderboard: getLeaderboard(game),
    correctAnswer: correct,
    questionNumber: game.currentQuestion + 1,
  });
}

function allAnswered(game) {
  const playerIds = Array.from(game.players.keys());
  return playerIds.length > 0 && playerIds.every(id => game.answers.has(id));
}

app.post('/api/upload-pdf', upload.single('pdf'), async (req, res) => {
  try {
    const data = await pdfParse(req.file.buffer);
    const text = data.text;
    const parsed = parsePdfText(text);
    if (parsed.length === 0) return res.status(400).json({ error: 'No questions found in PDF' });
    questions = parsed;
    fs.writeFileSync(path.join(__dirname, 'questions.json'), JSON.stringify(questions, null, 2));
    res.json({ count: parsed.length, questions: parsed });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

function parsePdfText(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const result = [];
  const questionPattern = /^(\d+)\.\s/;
  const skipPatterns = [/^Copyright/, /^_/, /^\(/, /^Countdown/, /^Chapter/, /^Problems/, /^2014/, /^National/, /^Founding/, /^Raytheon/, /^Northrop/, /^U\.S\./, /^CNA/, /^Phillips/, /^Texas/, /^3M/, /^Art of/, /^NextThought/, /^This booklet/];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const match = line.match(/^(\d+)\.\s+_/);
    if (match) { i++; continue; }

    const qMatch = line.match(questionPattern);
    if (qMatch && !skipPatterns.some(p => p.test(line))) {
      const num = parseInt(qMatch[1]);
      let qText = line.replace(questionPattern, '').trim();
      i++;
      while (i < lines.length && !lines[i].match(questionPattern) && !lines[i].match(/^\d+\.\s+_/) && !skipPatterns.some(p => p.test(lines[i])) && !lines[i].match(/^\(/)) {
        qText += ' ' + lines[i];
        i++;
      }
      result.push({ number: num, text: qText, answer: '' });
    } else {
      i++;
    }
  }
  return result;
}

io.on('connection', (socket) => {
  socket.on('create-game', (callback) => {
    const game = createGame();
    game.host = socket.id;
    socket.join(game.code);
    callback({ code: game.code, questions: game.questions });
  });

  socket.on('join-game', ({ code, name }, callback) => {
    const game = games.get(code?.toUpperCase());
    if (!game) return callback({ error: 'Game not found' });
    if (game.phase !== 'lobby') return callback({ error: 'Game already in progress' });

    const existing = Array.from(game.players.values()).find(p => p.name === name);
    if (existing) return callback({ error: 'Name already taken' });

    game.players.set(socket.id, { name, score: 0, socketId: socket.id });
    socket.join(game.code);
    socket.gameCode = game.code;
    callback({ ok: true });
    io.to(game.code).emit('players-updated', Array.from(game.players.values()).map(p => p.name));
  });

  socket.on('start-game', ({ code }) => {
    const game = games.get(code);
    if (!game || game.host !== socket.id) return;
    nextQuestion(game);
  });

  socket.on('next-question', ({ code }) => {
    const game = games.get(code);
    if (!game || game.host !== socket.id) return;
    if (game.phase === 'question') {
      endQuestion(game);
    } else {
      nextQuestion(game);
    }
  });

  socket.on('submit-answer', ({ code, answer }) => {
    const game = games.get(code);
    if (!game || game.phase !== 'question') return;
    if (game.answers.has(socket.id)) return;

    const correct = game.questions[game.currentQuestion]?.answer;
    const isCorrect = answer.trim().toLowerCase() === correct?.trim().toLowerCase();
    const timeBonus = Math.max(0, game.timeLeft);
    const points = isCorrect ? 100 + timeBonus * 2 : 0;

    game.answers.set(socket.id, { answer, isCorrect, points });
    const player = game.players.get(socket.id);
    if (player) player.score += points;

    socket.emit('answer-result', { isCorrect, points, correctAnswer: correct });

    const answeredCount = game.answers.size;
    const totalPlayers = game.players.size;
    io.to(game.code).emit('answer-count', { answered: answeredCount, total: totalPlayers });

    if (allAnswered(game)) endQuestion(game);
  });

  socket.on('set-default-time', ({ code, time }) => {
    const game = games.get(code);
    if (!game || game.host !== socket.id) return;
    game.defaultTime = Math.max(10, Math.min(300, time));
  });

  socket.on('set-question-time', ({ code, questionIndex, time }) => {
    const game = games.get(code);
    if (!game || game.host !== socket.id) return;
    game.questionTimes[questionIndex] = Math.max(10, Math.min(300, time));
  });

  socket.on('update-questions', ({ code, questions: newQuestions }) => {
    const game = games.get(code);
    if (!game || game.host !== socket.id) return;
    game.questions = newQuestions;
  });

  socket.on('update-question-text', ({ code, questionIndex, text }) => {
    const game = games.get(code);
    if (!game || game.host !== socket.id) return;
    if (game.questions[questionIndex]) {
      game.questions[questionIndex].text = text;
    }
  });

  socket.on('update-answer', ({ code, questionIndex, answer }) => {
    const game = games.get(code);
    if (!game || game.host !== socket.id) return;
    if (game.questions[questionIndex]) {
      game.questions[questionIndex].answer = answer;
    }
  });

  socket.on('disconnect', () => {
    for (const [code, game] of games) {
      if (game.players.has(socket.id)) {
        game.players.delete(socket.id);
        io.to(code).emit('players-updated', Array.from(game.players.values()).map(p => p.name));
      }
      if (game.host === socket.id) {
        if (game.timer) clearInterval(game.timer);
        games.delete(code);
        io.to(code).emit('game-ended');
      }
    }
  });
});

function nextQuestion(game) {
  game.currentQuestion++;
  game.answers.clear();
  if (game.currentQuestion >= game.questions.length) {
    game.phase = 'ended';
    io.to(game.code).emit('game-over', { leaderboard: getLeaderboard(game) });
    return;
  }
  game.phase = 'question';
  const q = game.questions[game.currentQuestion];
  io.to(game.code).emit('new-question', {
    number: game.currentQuestion + 1,
    total: game.questions.length,
    text: q.text,
  });
  startTimer(game);
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
