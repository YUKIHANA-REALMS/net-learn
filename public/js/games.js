(() => {
  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const GAMES = [
    {
      id: 'python',
      badge: 'PY',
      lang: 'Python',
      title: 'Python Playground',
      desc: 'Predict what small Python programs print and learn the basics step by step.',
      questions: [
        {
          prompt: 'What does this program print?',
          code: 'print(2 + 3 * 4)',
          options: ['14', '20', '24', '9'],
          answer: 0,
          explain: 'Multiplication happens before addition, so 3 * 4 = 12 and 2 + 12 = 14.'
        },
        {
          prompt: 'What is the output?',
          code: 'word = "Py"\nprint(word + "thon")',
          options: ['Python', 'Pythonthon', 'Py thon', 'Error'],
          answer: 0,
          explain: 'The + operator joins (concatenates) two strings together.'
        },
        {
          prompt: 'What number is printed?',
          code: 'print(len("hello"))',
          options: ['5', '4', '6', '0'],
          answer: 0,
          explain: 'len() counts the characters in a string. "hello" has 5 letters.'
        },
        {
          prompt: 'What does floor division return?',
          code: 'print(10 // 3)',
          options: ['3', '3.33', '4', '1'],
          answer: 0,
          explain: '// is floor division: it keeps the whole-number part and drops the remainder.'
        },
        {
          prompt: 'What does this print?',
          code: 'print(bool(0))',
          options: ['False', 'True', '0', 'None'],
          answer: 0,
          explain: 'In Python, 0 is treated as false, so bool(0) returns False.'
        },
        {
          prompt: 'What gets printed by this loop?',
          code: 'for i in range(2):\n    print(i)',
          options: ['0 then 1', '1 then 2', '0, 1, 2', '2 only'],
          answer: 0,
          explain: 'range(2) produces 0 and 1. The loop runs twice, printing one number per line.'
        },
        {
          prompt: 'What does the f-string produce?',
          code: 'name = "Ada"\nprint(f"Hi {name}")',
          options: ['Hi Ada', 'Hi {name}', 'Hi name', 'name'],
          answer: 0,
          explain: 'An f-string replaces anything inside { } with the value of that variable.'
        },
        {
          prompt: 'What is the result of this expression?',
          code: 'print(3 == 3 and 2 > 5)',
          options: ['False', 'True', '3', 'Error'],
          answer: 0,
          explain: 'and needs both sides to be true. 2 > 5 is false, so the whole expression is False.'
        }
      ]
    },
    {
      id: 'javascript',
      badge: 'JS',
      lang: 'JavaScript',
      title: 'JavaScript Lab',
      desc: 'Trace simple JavaScript snippets and master values, arrays and functions.',
      questions: [
        {
          prompt: 'What does the console show?',
          code: 'console.log(2 + "2")',
          options: ['"22"', '4', 'NaN', '"4"'],
          answer: 0,
          explain: 'Adding a number to a string turns the number into text and joins them: "2" + "2" = "22".'
        },
        {
          prompt: 'What value does x have at the end?',
          code: 'let x = 5;\nx += 3;\nconsole.log(x)',
          options: ['8', '53', '3', '15'],
          answer: 0,
          explain: 'x += 3 is shorthand for x = x + 3, so 5 + 3 = 8.'
        },
        {
          prompt: 'What is printed?',
          code: 'console.log([1, 2, 3].length)',
          options: ['3', '2', '1', 'undefined'],
          answer: 0,
          explain: '.length counts how many items are in the array.'
        },
        {
          prompt: 'What does typeof return?',
          code: 'console.log(typeof "hello")',
          options: ['"string"', '"text"', '"char"', '"word"'],
          answer: 0,
          explain: 'Text surrounded by quotes is a string in JavaScript, so typeof returns "string".'
        },
        {
          prompt: 'What is the remainder?',
          code: 'console.log(10 % 3)',
          options: ['1', '3', '0', '3.33'],
          answer: 0,
          explain: '% gives the remainder after division: 10 divided by 3 is 3 remainder 1.'
        },
        {
          prompt: 'What does map() return here?',
          code: 'const nums = [1, 2, 3];\nconsole.log(nums.map(n => n * 2))',
          options: ['[2, 4, 6]', '[1, 2, 3]', '[2, 2, 2]', '6'],
          answer: 0,
          explain: 'map() creates a new array by running the function on each item: each number is doubled.'
        },
        {
          prompt: 'What is logged?',
          code: 'console.log(true && false)',
          options: ['false', 'true', 'null', 'undefined'],
          answer: 0,
          explain: '&& (and) is only true when both sides are true. Here one side is false.'
        },
        {
          prompt: 'What does greet("Sam") return?',
          code: 'function greet(name) {\n  return "Hi " + name;\n}\nconsole.log(greet("Sam"))',
          options: ['Hi Sam', 'Hi name', 'greet Sam', 'Sam'],
          answer: 0,
          explain: 'The argument "Sam" fills the name parameter, so "Hi " + "Sam" becomes "Hi Sam".'
        }
      ]
    },
    {
      id: 'html',
      badge: 'HTML',
      lang: 'HTML',
      title: 'HTML Tag Match',
      desc: 'Pick the right HTML tag or attribute for each everyday web page task.',
      questions: [
        {
          prompt: 'Which tag creates the largest heading on a page?',
          options: ['<h1>', '<header>', '<big>', '<title>'],
          answer: 0,
          explain: '<h1> is the main heading. h2 through h6 get progressively smaller.'
        },
        {
          prompt: 'Which tag displays an image?',
          options: ['<img src="cat.png">', '<image src="cat.png">', '<picture src="cat.png">', '<media src="cat.png">'],
          answer: 0,
          explain: '<img> is the image element and src points to the file.'
        },
        {
          prompt: 'Which tag creates a link to another page?',
          options: [
            '<a href="https://example.com">Visit</a>',
            '<link href="https://example.com">Visit</link>',
            '<url src="https://example.com">Visit</url>',
            '<href>Visit</href>'
          ],
          answer: 0,
          explain: 'The anchor tag <a> with an href attribute creates a clickable link.'
        },
        {
          prompt: 'Which element makes a bulleted (unordered) list?',
          options: ['<ul>', '<ol>', '<li>', '<list>'],
          answer: 0,
          explain: '<ul> is an unordered list. Put each item inside its own <li> tag.'
        },
        {
          prompt: 'Which tag wraps a paragraph of text?',
          options: ['<p>', '<paragraph>', '<text>', '<span>'],
          answer: 0,
          explain: '<p> defines a paragraph and adds space around it.'
        },
        {
          prompt: 'Which tag adds a line break inside text?',
          options: ['<br>', '<lb>', '<break>', '<newline>'],
          answer: 0,
          explain: '<br> inserts a line break inside a block of text.'
        },
        {
          prompt: 'Which attribute gives an image a text description for accessibility?',
          options: ['alt', 'title', 'desc', 'aria-src'],
          answer: 0,
          explain: 'alt is read by screen readers and shown if the image cannot load.'
        },
        {
          prompt: 'Which tag creates a clickable button?',
          options: ['<button>Click</button>', '<btn>Click</btn>', '<click>Click</click>', '<input-click>'],
          answer: 0,
          explain: '<button> is the standard element for a clickable button.'
        }
      ]
    },
    {
      id: 'css',
      badge: 'CSS',
      lang: 'CSS',
      title: 'CSS Styling Game',
      desc: 'Match the right CSS selector or rule to style a page like a pro.',
      questions: [
        {
          prompt: 'Which property changes the color of text?',
          options: ['color', 'font-color', 'text-color', 'background'],
          answer: 0,
          explain: 'color sets the text color. background-color sets the background instead.'
        },
        {
          prompt: 'Which rule makes text bold?',
          options: ['font-weight: bold;', 'text-weight: bold;', 'font-style: bold;', 'bold: true;'],
          answer: 0,
          explain: 'font-weight controls how thick the text is; bold is a common value.'
        },
        {
          prompt: 'Which selector targets an element with class="card"?',
          options: ['.card', '#card', 'card', '*card'],
          answer: 0,
          explain: 'A dot (.) selects a class. Hashes (#) select ids.'
        },
        {
          prompt: 'Which selector targets id="header"?',
          options: ['#header', '.header', 'header', '@header'],
          answer: 0,
          explain: 'A hash (#) selects an id, so #header matches id="header".'
        },
        {
          prompt: "Which property adds space inside an element's border?",
          options: ['padding', 'margin', 'border-spacing', 'gap'],
          answer: 0,
          explain: 'padding is space inside the border. margin is space outside the border.'
        },
        {
          prompt: 'Which rule centers text horizontally?',
          options: ['text-align: center;', 'align-text: center;', 'text-center: true;', 'center: text;'],
          answer: 0,
          explain: 'text-align: center; aligns inline content like text to the middle.'
        },
        {
          prompt: "Which property sets the color behind an element's content?",
          options: ['background-color', 'color', 'fill', 'outline-color'],
          answer: 0,
          explain: 'background-color fills the area behind the content.'
        },
        {
          prompt: 'Which rule turns an element into a flex container?',
          options: ['display: flex;', 'position: flex;', 'flex: on;', 'layout: flex;'],
          answer: 0,
          explain: 'display: flex; enables flexbox layout for the element and its children.'
        }
      ]
    }
  ];

  const overlay = document.getElementById('gameOverlay');
  const grid = document.getElementById('gamesGrid');
  const bodyEl = document.getElementById('gameBody');
  const titleEl = document.getElementById('gameTitle');
  const subtitleEl = document.getElementById('gameSubtitle');
  const langBadge = document.getElementById('gameLangBadge');
  const progressFill = document.getElementById('gameProgressFill');
  const progressText = document.getElementById('gameProgressText');
  if (!overlay || !grid || !bodyEl) return;

  let current = null;

  function bestKey(id) { return 'netlearn_game_best_' + id; }
  function getBest(id) {
    const n = Number(localStorage.getItem(bestKey(id)));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  function setBest(id, score) {
    if (score > getBest(id)) {
      try { localStorage.setItem(bestKey(id), String(score)); } catch {}
    }
  }

  function renderCards() {
    grid.innerHTML = GAMES.map((g, i) => {
      const best = getBest(g.id);
      return `
        <button type="button" class="game-card ${g.id}" data-game-index="${i}">
          <span class="game-card-icon">${esc(g.badge)}</span>
          <h4>${esc(g.title)}</h4>
          <p>${esc(g.desc)}</p>
          <span class="game-card-footer">
            <span class="game-card-meta">${g.questions.length} questions • ${best ? 'Best ' + best + '/' + g.questions.length : 'Beginner'}</span>
            <span class="game-card-play">Play →</span>
          </span>
        </button>`;
    }).join('');
    grid.querySelectorAll('[data-game-index]').forEach(btn => {
      btn.addEventListener('click', () => openGame(Number(btn.dataset.gameIndex)));
    });
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function prepareQuestion(q) {
    const entries = q.options.map((text, i) => ({ text, correct: i === q.answer }));
    const shuffled = shuffle(entries);
    return { ...q, shuffled, correctIndex: shuffled.findIndex(x => x.correct) };
  }

  function openGame(index) {
    const game = GAMES[index];
    if (!game) return;
    current = { game, index: 0, score: 0, answered: false, questions: shuffle(game.questions).map(prepareQuestion) };
    titleEl.textContent = game.title;
    subtitleEl.textContent = game.lang + ' • ' + game.questions.length + ' beginner questions';
    langBadge.textContent = game.badge;
    overlay.classList.add('show');
    overlay.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    renderQuestion();
  }

  function closeGame() {
    overlay.classList.remove('show');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    current = null;
  }

  function updateProgress(done) {
    const total = current.questions.length;
    const pct = Math.round((done / total) * 100);
    progressFill.style.width = pct + '%';
    progressText.textContent = `${done} / ${total}`;
  }

  function renderQuestion() {
    if (!current) return;
    const { game, questions, index } = current;
    const q = questions[index];
    current.answered = false;
    updateProgress(index);
    bodyEl.innerHTML = `
      <p class="game-question-label">Question ${index + 1} of ${questions.length}</p>
      <p class="game-prompt">${esc(q.prompt)}</p>
      ${q.code ? `<pre class="game-code">${esc(q.code)}</pre>` : ''}
      <div class="game-options">
        ${q.shuffled.map((opt, i) => `<button type="button" class="game-option" data-opt="${i}">${esc(opt.text)}</button>`).join('')}
      </div>
      <div class="game-feedback hidden" id="gameFeedback"></div>
      <div class="game-actions hidden" id="gameActions">
        <button type="button" class="btn btn-white btn-small" id="gameNextBtn">${index + 1 >= questions.length ? 'See results' : 'Next question'}</button>
      </div>`;
    bodyEl.querySelectorAll('[data-opt]').forEach(btn => {
      btn.addEventListener('click', () => answerQuestion(Number(btn.dataset.opt)));
    });
  }

  function answerQuestion(picked) {
    if (!current || current.answered) return;
    current.answered = true;
    const q = current.questions[current.index];
    const correct = picked === q.correctIndex;
    if (correct) current.score += 1;
    const buttons = bodyEl.querySelectorAll('[data-opt]');
    buttons.forEach((btn, i) => {
      btn.disabled = true;
      if (i === q.correctIndex) btn.classList.add('correct');
      else if (i === picked) btn.classList.add('wrong');
    });
    const fb = document.getElementById('gameFeedback');
    if (fb) {
      fb.classList.remove('hidden', 'ok', 'bad');
      fb.classList.add(correct ? 'ok' : 'bad');
      fb.innerHTML = `<strong>${correct ? 'Correct!' : 'Not quite.'}</strong>${esc(q.explain)}`;
    }
    updateProgress(current.index + 1);
    const actions = document.getElementById('gameActions');
    if (actions) actions.classList.remove('hidden');
    document.getElementById('gameNextBtn')?.addEventListener('click', nextQuestion);
  }

  function nextQuestion() {
    if (!current) return;
    current.index += 1;
    if (current.index >= current.questions.length) renderResult();
    else renderQuestion();
  }

  function renderResult() {
    if (!current) return;
    const { game, score, questions } = current;
    setBest(game.id, score);
    const total = questions.length;
    const pct = Math.round((score / total) * 100);
    let emoji = '🌱';
    let heading = 'Good start!';
    if (pct === 100) { emoji = '🏆'; heading = 'Perfect score!'; }
    else if (pct >= 75) { emoji = '🎉'; heading = 'Great job!'; }
    else if (pct >= 50) { emoji = '💪'; heading = 'Nice effort!'; }
    const wrong = total - score;
    bodyEl.innerHTML = `
      <div class="game-result">
        <div class="game-result-emoji">${emoji}</div>
        <h4>${heading}</h4>
        <p>You finished <strong>${esc(game.title)}</strong>. Review the explanations and play again to improve!</p>
        <div class="game-result-stats">
          <div class="game-stat"><strong>${score}/${total}</strong><span>Score</span></div>
          <div class="game-stat"><strong>${pct}%</strong><span>Accuracy</span></div>
          <div class="game-stat"><strong>${score * 10} XP</strong><span>Earned</span></div>
        </div>
        ${wrong > 0 ? `<p class="muted small">${wrong} question${wrong === 1 ? '' : 's'} to review — try again anytime!</p>` : '<p class="muted small">You answered every question correctly. Impressive!</p>'}
        <div class="game-actions" style="justify-content:center">
          <button type="button" class="btn btn-ghost-dark btn-small" id="gameBackBtn">Back to games</button>
          <button type="button" class="btn btn-white btn-small" id="gameReplayBtn">Play again</button>
        </div>
      </div>`;
    updateProgress(total);
    document.getElementById('gameBackBtn')?.addEventListener('click', () => { renderCards(); closeGame(); });
    document.getElementById('gameReplayBtn')?.addEventListener('click', () => openGame(GAMES.indexOf(game)));
  }

  document.getElementById('gameCloseBtn')?.addEventListener('click', closeGame);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeGame(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('show')) closeGame();
  });

  renderCards();
})();
