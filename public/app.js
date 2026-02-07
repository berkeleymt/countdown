const socket = io();
let gameCode = null;
let isHost = false;
let questions = [];
let timerTotal = 60;

const CIRCUMFERENCE = 2 * Math.PI * 54; // 339.292

const $ = (id) => document.getElementById(id);
const hide = (el) => el.classList.add('hidden');
const show = (el) => el.classList.remove('hidden');

function renderLatex(el) {
  if (typeof renderMathInElement === 'function') {
    renderMathInElement(el, {
      delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '$', right: '$', display: false },
      ],
      throwOnError: false,
    });
  }
}

function setLatexContent(el, text) {
  el.textContent = text;
  renderLatex(el);
}

function hideAll() {
  ['home-screen','join-screen','host-lobby','host-game','host-game-over',
   'player-lobby','player-question','player-leaderboard','player-game-over']
    .forEach(id => hide($(id)));
}

function showNavbar(code) {
  show($('navbar'));
  $('nav-game-code').textContent = code || '';
}

function hideNavbar() {
  hide($('navbar'));
}

function goHome() {
  hideAll();
  hideNavbar();
  gameCode = null;
  isHost = false;
  show($('home-screen'));
}

function confirmGoHome() {
  if (confirm('Leave the current game and return home?')) {
    location.reload();
  }
}

function showJoinForm() {
  hideAll();
  showNavbar('');
  show($('join-screen'));
  $('join-code').focus();
}

function showHostSetup() {
  isHost = true;
  socket.emit('create-game', (data) => {
    gameCode = data.code;
    questions = data.questions;
    hideAll();
    showNavbar(gameCode);
    show($('host-lobby'));
    $('lobby-code').textContent = gameCode;
    renderHostQuestionList();
  });
}

function renderHostQuestionList() {
  $('q-total').textContent = questions.length;
  const list = $('host-question-list');
  list.innerHTML = '';
  questions.forEach((q, i) => {
    const div = document.createElement('div');
    div.className = 'question-item';

    const num = document.createElement('span');
    num.className = 'q-num';
    num.textContent = q.number || i + 1;

    const preview = document.createElement('span');
    preview.className = 'q-text';
    preview.title = q.text;
    setLatexContent(preview, q.text);

    const editBtn = document.createElement('button');
    editBtn.className = 'btn btn-outline q-edit-btn';
    editBtn.textContent = 'Edit';
    editBtn.onclick = () => openQuestionEditor(i);

    const ansInput = document.createElement('input');
    ansInput.type = 'text';
    ansInput.value = q.answer || '';
    ansInput.placeholder = 'Answer';
    ansInput.style.width = '120px';
    ansInput.onchange = () => updateAnswer(i, ansInput.value);

    div.appendChild(num);
    div.appendChild(preview);
    div.appendChild(editBtn);
    div.appendChild(ansInput);
    list.appendChild(div);
  });
}

let activeEditorIndex = null;

function openQuestionEditor(idx) {
  activeEditorIndex = idx;
  const textarea = $('edit-textarea');
  const preview = $('edit-preview');
  textarea.value = questions[idx].text;
  setLatexContent(preview, questions[idx].text);
  show($('edit-modal'));
  textarea.focus();
}

function closeEditor() {
  hide($('edit-modal'));
  activeEditorIndex = null;
}

function saveEditor() {
  if (activeEditorIndex === null) return;
  const text = $('edit-textarea').value;
  questions[activeEditorIndex].text = text;
  socket.emit('update-question-text', { code: gameCode, questionIndex: activeEditorIndex, text });
  renderHostQuestionList();
  closeEditor();
}

function onEditorInput() {
  setLatexContent($('edit-preview'), $('edit-textarea').value);
}

function esc(s) { return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function updateAnswer(idx, val) {
  questions[idx].answer = val;
  socket.emit('update-answer', { code: gameCode, questionIndex: idx, answer: val });
}

function setDefaultTime() {
  const t = parseInt($('default-time').value) || 60;
  socket.emit('set-default-time', { code: gameCode, time: t });
}

async function uploadPdf(e) {
  const file = e.target.files[0];
  if (!file) return;
  const status = $('upload-status');
  status.textContent = 'Uploading...';
  status.style.color = 'var(--muted)';
  const fd = new FormData();
  fd.append('pdf', file);
  try {
    const res = await fetch('/api/upload-pdf', { method: 'POST', body: fd });
    const data = await res.json();
    if (res.ok) {
      status.textContent = `Loaded ${data.count} questions from PDF`;
      status.style.color = 'var(--green)';
      questions = data.questions;
      renderHostQuestionList();
      socket.emit('update-questions', { code: gameCode, questions });
    } else {
      status.textContent = data.error || 'Upload failed';
      status.style.color = 'var(--red)';
    }
  } catch (err) {
    status.textContent = 'Upload failed';
    status.style.color = 'var(--red)';
  }
}

function joinGame() {
  const code = $('join-code').value.trim().toUpperCase();
  const name = $('join-name').value.trim();
  if (!code || !name) { $('join-error').textContent = 'Enter both code and name'; return; }
  socket.emit('join-game', { code, name }, (res) => {
    if (res.error) { $('join-error').textContent = res.error; return; }
    gameCode = code;
    isHost = false;
    hideAll();
    showNavbar(gameCode);
    show($('player-lobby'));
  });
}

$('join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('join-name').focus(); });
$('join-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinGame(); });

function startGame() { socket.emit('start-game', { code: gameCode }); }
function hostNext() { socket.emit('next-question', { code: gameCode }); }

function submitAnswer() {
  const answer = $('player-answer').value.trim();
  if (!answer) return;
  socket.emit('submit-answer', { code: gameCode, answer });
  $('player-answer').disabled = true;
  $('player-answer-group').querySelector('.btn').disabled = true;
}

$('player-answer').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitAnswer();
});

function renderLeaderboard(tbody, leaderboard) {
  tbody.innerHTML = '';
  leaderboard.forEach((p, i) => {
    const tr = document.createElement('tr');
    const rankClass = i < 3 ? `rank-${i + 1}` : '';
    tr.innerHTML = `
      <td class="rank ${rankClass}">${i + 1}</td>
      <td>${esc(p.name)}</td>
      <td class="score-col">${p.score}</td>
    `;
    tbody.appendChild(tr);
  });
}

function updateTimerUI(prefix, timeLeft, total) {
  const textEl = $(`${prefix}-timer`);
  const ringEl = $(`${prefix}-timer-ring`);

  textEl.textContent = timeLeft;
  textEl.className = 'timer-ring-text';
  ringEl.className = 'timer-ring-fill';

  const offset = CIRCUMFERENCE * (1 - timeLeft / total);
  ringEl.style.strokeDashoffset = offset;

  if (timeLeft <= 10) { textEl.classList.add('danger'); ringEl.classList.add('danger'); }
  else if (timeLeft <= 20) { textEl.classList.add('warning'); ringEl.classList.add('warning'); }
}

// Socket events
socket.on('players-updated', (players) => {
  $('player-count').textContent = players.length;
  $('lobby-players').innerHTML = players.map(n => `<span class="player-tag">${esc(n)}</span>`).join('');
  $('player-lobby-players').innerHTML = players.map(n => `<span class="player-tag">${esc(n)}</span>`).join('');
});

socket.on('new-question', ({ number, total, text }) => {
  if (isHost) {
    hideAll();
    showNavbar(gameCode);
    show($('host-game'));
    hide($('host-leaderboard-section'));
    show($('host-skip-btn'));
    hide($('host-next-btn'));
    $('host-q-number').textContent = `Question ${number} of ${total}`;
    setLatexContent($('host-q-text'), text);
    $('host-answer-count').textContent = '';
  } else {
    hideAll();
    showNavbar(gameCode);
    show($('player-question'));
    $('player-q-number').textContent = `Question ${number} of ${total}`;
    setLatexContent($('player-q-text'), text);
    $('player-answer').value = '';
    $('player-answer').disabled = false;
    const btn = $('player-answer-group').querySelector('.btn');
    if (btn) btn.disabled = false;
    show($('player-answer-group'));
    hide($('player-feedback'));
    $('player-answer').focus();
  }
});

socket.on('timer', ({ timeLeft, total }) => {
  timerTotal = total;
  if (isHost) updateTimerUI('host', timeLeft, total);
  else updateTimerUI('player', timeLeft, total);
});

socket.on('answer-count', ({ answered, total }) => {
  if (isHost) {
    $('host-answer-count').textContent = `${answered} / ${total} answered`;
  }
});

socket.on('answer-result', ({ isCorrect, points, correctAnswer }) => {
  const fb = $('player-feedback');
  show(fb);
  fb.className = `answer-feedback ${isCorrect ? 'correct' : 'incorrect'}`;
  fb.innerHTML = isCorrect
    ? `<div class="points">+${points}</div><div>Correct!</div>`
    : `<div class="points">+0</div><div>Incorrect. Answer: <span class="correct-inline"></span></div>`;
  if (!isCorrect) {
    setLatexContent(fb.querySelector('.correct-inline'), correctAnswer);
  }
});

socket.on('show-leaderboard', ({ leaderboard, correctAnswer }) => {
  if (isHost) {
    show($('host-leaderboard-section'));
    hide($('host-skip-btn'));
    show($('host-next-btn'));
    setLatexContent($('host-correct-answer'), correctAnswer);
    renderLeaderboard($('host-leaderboard-body'), leaderboard);
  } else {
    hideAll();
    showNavbar(gameCode);
    show($('player-leaderboard'));
    setLatexContent($('player-correct-answer'), correctAnswer);
    renderLeaderboard($('player-leaderboard-body'), leaderboard);
  }
});

socket.on('game-over', ({ leaderboard }) => {
  hideAll();
  showNavbar(gameCode);
  if (isHost) {
    show($('host-game-over'));
    renderLeaderboard($('final-leaderboard-body'), leaderboard);
  } else {
    show($('player-game-over'));
    renderLeaderboard($('player-final-body'), leaderboard);
  }
});

socket.on('game-ended', () => {
  alert('The host has ended the game.');
  location.reload();
});
