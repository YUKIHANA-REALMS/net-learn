(() => {
  'use strict';

  const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const CAT_SVG = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#f5e6c8"/>' +
    '<polygon points="12,34 20,10 36,26" fill="#e08b3e"/><polygon points="68,34 60,10 44,26" fill="#e08b3e"/>' +
    '<circle cx="40" cy="46" r="24" fill="#e08b3e"/><circle cx="31" cy="43" r="3.5" fill="#222"/>' +
    '<circle cx="49" cy="43" r="3.5" fill="#222"/><polygon points="37,52 43,52 40,56" fill="#c45b6e"/>' +
    '<path d="M40 56 Q35 62 30 58 M40 56 Q45 62 50 58" stroke="#222" stroke-width="2" fill="none"/></svg>'
  );

  // ---------------------------------------------------------------------------
  // EASY NOTES — plain English lessons with live code + input/output examples
  // Each note can also be "edited" by a beginner to see the output change live.
  // ---------------------------------------------------------------------------
  const NOTES = {
    python: {
      name: 'Python',
      badge: 'PY',
      intro: 'Python is a beginner-friendly language. You write plain instructions and Python runs them from top to bottom.',
      lessons: [
        {
          title: '1. print() shows text on screen',
          simple: 'print() is how Python talks to you. Put words inside quotes " " and Python shows exactly those words.',
          code: 'print("Hello, world!")',
          input: '(none)',
          output: 'Hello, world!',
          steps: [
            { line: 1, say: 'Python reads line 1. It sees print(), so it shows the text inside the quotes.', vars: 'no variables yet', out: 'Hello, world!' }
          ],
          tryLabel: 'Change the message',
          tryVal: 'Hello, world!',
          tryFn: (v) => ({ code: `print("${v}")`, input: '(none)', output: v || '(empty text)' })
        },
        {
          title: '2. A variable is a labeled box',
          simple: 'A variable stores a value so you can use it later. name = "Ada" puts "Ada" in a box called name. The + sign joins two texts.',
          code: 'name = "Ada"\nprint("Hi " + name)',
          input: '(none)',
          output: 'Hi Ada',
          steps: [
            { line: 1, say: 'Make a box named "name" and put "Ada" inside it.', vars: 'name = "Ada"', out: '(nothing printed yet)' },
            { line: 2, say: 'Join "Hi " with the value in the box: "Hi " + "Ada".', vars: 'name = "Ada"', out: 'Hi Ada' }
          ],
          tryLabel: 'Try another name',
          tryVal: 'Ada',
          tryFn: (v) => ({ code: `name = "${v}"\nprint("Hi " + name)`, input: '(none)', output: 'Hi ' + v })
        },
        {
          title: '3. input() asks the user a question',
          simple: 'input() pauses and waits for you to type something. Whatever you type is saved into a variable as text.',
          code: 'name = input("Your name? ")\nprint("Welcome, " + name)',
          input: 'Sam',
          output: 'Your name? Welcome, Sam',
          steps: [
            { line: 1, say: 'Python asks "Your name? " and you type Sam. It saves Sam in the name box.', vars: 'name = "Sam"', out: 'Your name? ' },
            { line: 2, say: 'Join "Welcome, " with Sam and print it.', vars: 'name = "Sam"', out: 'Your name? Welcome, Sam' }
          ],
          tryLabel: 'Type a different input',
          tryVal: 'Sam',
          tryFn: (v) => ({ code: 'name = input("Your name? ")\nprint("Welcome, " + name)', input: v, output: 'Your name? Welcome, ' + v })
        },
        {
          title: '4. Math works like school math',
          simple: '+ adds, - subtracts, * multiplies, / divides. // divides and keeps only the whole number (drops the remainder).',
          code: 'a = 10\nprint(a // 3)\nprint(a % 3)',
          input: '(none)',
          output: '3\n1',
          steps: [
            { line: 1, say: 'Put the number 10 in a box called a.', vars: 'a = 10', out: '(nothing yet)' },
            { line: 2, say: '10 // 3 means "how many whole 3s fit in 10?" Answer: 3.', vars: 'a = 10', out: '3' },
            { line: 3, say: '10 % 3 means "what is left over?" 10 - 9 = 1.', vars: 'a = 10', out: '3\n1' }
          ],
          tryLabel: 'Change the starting number',
          tryVal: '10',
          tryFn: (v) => {
            const n = Number.parseInt(v, 10);
            if (!Number.isFinite(n)) return { code: 'a = 10\nprint(a // 3)\nprint(a % 3)', input: '(none)', output: '3\n1' };
            return { code: `a = ${n}\nprint(a // 3)\nprint(a % 3)`, input: '(none)', output: `${Math.floor(n / 3)}\n${((n % 3) + 3) % 3}` };
          }
        },
        {
          title: '5. A loop repeats work',
          simple: 'for i in range(3): runs the indented lines 3 times. i counts 0, 1, 2. The 4 spaces tell Python "this line belongs to the loop".',
          code: 'for i in range(3):\n    print(i)',
          input: '(none)',
          output: '0\n1\n2',
          steps: [
            { line: 1, say: 'Start a loop that counts from 0 up to (but not including) 3.', vars: 'i = 0', out: '(nothing yet)' },
            { line: 2, say: 'Print i → 0. Then go back and count to 1.', vars: 'i = 0 → 1', out: '0' },
            { line: 2, say: 'Print i → 1. Then go back and count to 2.', vars: 'i = 1 → 2', out: '0\n1' },
            { line: 2, say: 'Print i → 2. The loop is finished.', vars: 'i = 2 (done)', out: '0\n1\n2' }
          ],
          tryLabel: 'How many times should it repeat?',
          tryVal: '3',
          tryFn: (v) => {
            const n = Math.min(6, Math.max(0, Number.parseInt(v, 10) || 0));
            return { code: `for i in range(${n}):\n    print(i)`, input: '(none)', output: Array.from({ length: n }, (_, i) => i).join('\n') || '(prints nothing)' };
          }
        }
      ]
    },
    javascript: {
      name: 'JavaScript',
      badge: 'JS',
      intro: 'JavaScript makes web pages interactive. It runs inside your browser, and console.log() prints messages for you to see.',
      lessons: [
        {
          title: '1. console.log() shows a value',
          simple: 'console.log() is JavaScript\'s version of print(). Text goes in quotes " ".',
          code: 'console.log("Hello, browser!");',
          input: '(none)',
          output: 'Hello, browser!',
          steps: [
            { line: 1, say: 'Send the text "Hello, browser!" to the console.', vars: 'no variables yet', out: 'Hello, browser!' }
          ],
          tryLabel: 'Change the message',
          tryVal: 'Hello, browser!',
          tryFn: (v) => ({ code: `console.log("${v}");`, input: '(none)', output: v || '(empty text)' })
        },
        {
          title: '2. let makes a box for a value',
          simple: 'let creates a variable. x += 3 is short for x = x + 3: "add 3 to whatever is already in x".',
          code: 'let x = 5;\nx += 3;\nconsole.log(x);',
          input: '(none)',
          output: '8',
          steps: [
            { line: 1, say: 'Create box x and put 5 inside.', vars: 'x = 5', out: '(nothing yet)' },
            { line: 2, say: 'Add 3 to x: 5 + 3 = 8. Save 8 back in x.', vars: 'x = 8', out: '(nothing yet)' },
            { line: 3, say: 'Show the value of x.', vars: 'x = 8', out: '8' }
          ],
          tryLabel: 'Start with a different number',
          tryVal: '5',
          tryFn: (v) => {
            const n = Number.parseInt(v, 10);
            if (!Number.isFinite(n)) return { code: 'let x = 5;\nx += 3;\nconsole.log(x);', input: '(none)', output: '8' };
            return { code: `let x = ${n};\nx += 3;\nconsole.log(x);`, input: '(none)', output: String(n + 3) };
          }
        },
        {
          title: '3. Numbers + text become text',
          simple: 'When you join a number with a string using +, JavaScript turns the number into text and glues them together.',
          code: 'console.log(2 + "2");',
          input: '(none)',
          output: '"22"',
          steps: [
            { line: 1, say: 'One side is text ("2"), so 2 becomes "2" and joins: "2" + "2" = "22".', vars: 'text result', out: '"22"' }
          ],
          tryLabel: 'Change the number',
          tryVal: '2',
          tryFn: (v) => ({ code: `console.log(${esc(v)} + "2");`, input: '(none)', output: `"${v}2"` })
        },
        {
          title: '4. A function is a reusable recipe',
          simple: 'A function takes an input (called a parameter), does something with it, and can give back a result with return.',
          code: 'function greet(name) {\n  return "Hi " + name;\n}\nconsole.log(greet("Sam"));',
          input: '"Sam"',
          output: 'Hi Sam',
          steps: [
            { line: 1, say: 'Define a recipe called greet that needs one value: name.', vars: 'recipe ready', out: '(nothing yet)' },
            { line: 3, say: 'Call greet("Sam"): name becomes "Sam".', vars: 'name = "Sam"', out: '(nothing yet)' },
            { line: 2, say: 'Give back "Hi " + "Sam" → "Hi Sam".', vars: 'name = "Sam"', out: 'Hi Sam' },
            { line: 4, say: 'Print the value that came back.', vars: 'name = "Sam"', out: 'Hi Sam' }
          ],
          tryLabel: 'Call it with another name',
          tryVal: 'Sam',
          tryFn: (v) => ({ code: 'function greet(name) {\n  return "Hi " + name;\n}\nconsole.log(greet(' + JSON.stringify(v) + '));', input: JSON.stringify(v), output: 'Hi ' + v })
        },
        {
          title: '5. Arrays hold a list of things',
          simple: 'An array is a list written with [ ]. Each item has a position starting at 0. .length tells you how many items are inside.',
          code: 'const items = ["HTML", "CSS", "JS"];\nconsole.log(items.length);',
          input: '(none)',
          output: '3',
          steps: [
            { line: 1, say: 'Put 3 words in a list called items.', vars: 'items = ["HTML", "CSS", "JS"]', out: '(nothing yet)' },
            { line: 2, say: '.length counts the items: 3.', vars: 'items.length = 3', out: '3' }
          ],
          tryLabel: 'Add or remove words (comma separated)',
          tryVal: 'HTML, CSS, JS',
          tryFn: (v) => {
            const items = v.split(',').map(s => s.trim()).filter(Boolean);
            return { code: `const items = [${items.map(s => '"' + s + '"').join(', ')}];\nconsole.log(items.length);`, input: '(none)', output: String(items.length) };
          }
        }
      ]
    },
    html: {
      name: 'HTML',
      badge: 'HTML',
      intro: 'HTML is the skeleton of a web page. Tags like <h1> and <p> tell the browser what each piece of content is.',
      lessons: [
        {
          title: '1. Tags wrap content',
          simple: 'Most tags come in pairs: an opening tag <h1> and a closing tag </h1>. Text between them becomes a big heading.',
          code: '<h1>Hello, world!</h1>',
          input: '(browser renders the code)',
          output: 'A big heading: Hello, world!',
          preview: '<h1>Hello, world!</h1>',
          steps: [
            { line: 1, say: '<h1> starts the biggest heading; </h1> ends it.', vars: 'tag = h1', out: 'Big heading: Hello, world!' }
          ],
          tryLabel: 'Change the heading text',
          tryVal: 'Hello, world!',
          tryFn: (v) => ({ code: `<h1>${esc(v)}</h1>`, input: '(browser renders the code)', output: 'A big heading: ' + v, preview: `<h1>${esc(v)}</h1>` })
        },
        {
          title: '2. Paragraphs and line breaks',
          simple: '<p> makes a paragraph with space above and below it. <br> puts a line break inside text.',
          code: '<p>First line<br>Second line</p>',
          input: '(browser renders the code)',
          output: 'Two lines inside one paragraph',
          preview: '<p>First line<br>Second line</p>',
          steps: [
            { line: 1, say: '<p> opens a paragraph, <br> jumps to a new line, </p> closes it.', vars: 'tag = p', out: 'First line / Second line' }
          ],
          tryLabel: 'Change the first line',
          tryVal: 'First line',
          tryFn: (v) => ({ code: `<p>${esc(v)}<br>Second line</p>`, input: '(browser renders the code)', output: v + ' / Second line', preview: `<p>${esc(v)}<br>Second line</p>` })
        },
        {
          title: '3. Links use <a> and href',
          simple: 'The anchor tag <a> makes clickable text. href is the address where the link goes.',
          code: '<a href="https://example.com">Visit site</a>',
          input: '(click the link in the preview)',
          output: 'Clickable text: Visit site',
          preview: '<a href="https://example.com" target="_blank" rel="noopener">Visit site</a>',
          steps: [
            { line: 1, say: 'href holds the web address; the text between > and </a> is what you see.', vars: 'href = https://example.com', out: 'Visit site (clickable)' }
          ],
          tryLabel: 'Change the link text',
          tryVal: 'Visit site',
          tryFn: (v) => ({ code: `<a href="https://example.com">${esc(v)}</a>`, input: '(click the link in the preview)', output: 'Clickable text: ' + v, preview: `<a href="https://example.com" target="_blank" rel="noopener">${esc(v)}</a>` })
        },
        {
          title: '4. Images use <img> and alt',
          simple: '<img> shows a picture. src is where the picture comes from. alt describes the picture for people who cannot see it.',
          code: '<img src="cat.png" alt="A cat">',
          input: '(browser loads the image)',
          output: 'Picture of a cat with description "A cat"',
          preview: `<img src="${CAT_SVG}" alt="A cat" style="max-width:110px;border-radius:10px">`,
          steps: [
            { line: 1, say: 'src tells the browser which picture to load; alt is the text description.', vars: 'alt = "A cat"', out: 'Picture shown' }
          ],
          tryLabel: 'Change the alt description',
          tryVal: 'A cat',
          tryFn: (v) => ({ code: `<img src="cat.png" alt="${esc(v)}">`, input: '(browser loads the image)', output: 'Picture with description "' + v + '"', preview: `<img src="${CAT_SVG}" alt="${esc(v)}" style="max-width:110px;border-radius:10px">` })
        }
      ]
    },
    css: {
      name: 'CSS',
      badge: 'CSS',
      intro: 'CSS is the style of a page. Rules like color: red; change how HTML elements look.',
      lessons: [
        {
          title: '1. color changes text color',
          simple: 'Write property: value; inside a style. color changes the letters; background-color changes the area behind them.',
          code: 'p { color: #2965f1; }',
          input: '<p>Blue text</p>',
          output: 'The text "Blue text" appears blue',
          preview: '<p style="color:#2965f1;font-weight:600">Blue text</p>',
          steps: [
            { line: 1, say: 'Find every <p> element and set its text color to blue (#2965f1).', vars: 'color = #2965f1', out: 'Blue text' }
          ],
          tryLabel: 'Pick a color name',
          tryVal: 'tomato',
          tryFn: (v) => ({ code: `p { color: ${esc(v)}; }`, input: '<p>Colored text</p>', output: '"Colored text" appears in ' + v, preview: `<p style="color:${esc(v)};font-weight:600">Colored text</p>` })
        },
        {
          title: '2. A dot targets a class',
          simple: 'In HTML you can write class="card". In CSS you target it with a dot: .card { ... }. A # targets an id instead.',
          code: '.card {\n  background-color: #e8f0ff;\n  border-radius: 12px;\n  padding: 14px;\n}',
          input: '<div class="card">Hello</div>',
          output: 'A soft blue rounded box with space around "Hello"',
          preview: '<div style="background-color:#e8f0ff;border-radius:12px;padding:14px">Hello</div>',
          steps: [
            { line: 1, say: '.card means "every element with class=card".', vars: 'selector = .card', out: '(styling applied)' },
            { line: 2, say: 'Paint the box light blue.', vars: 'background-color = #e8f0ff', out: '(styling applied)' },
            { line: 3, say: 'Round the corners.', vars: 'border-radius = 12px', out: '(styling applied)' },
            { line: 4, say: 'Add 14px of space inside the box.', vars: 'padding = 14px', out: 'Rounded blue box' }
          ],
          tryLabel: 'Change the corner roundness (px)',
          tryVal: '12',
          tryFn: (v) => ({ code: `.card {\n  background-color: #e8f0ff;\n  border-radius: ${esc(v)}px;\n  padding: 14px;\n}`, input: '<div class="card">Hello</div>', output: 'Rounded box with ' + v + 'px corners', preview: `<div style="background-color:#e8f0ff;border-radius:${esc(v)}px;padding:14px">Hello</div>` })
        },
        {
          title: '3. padding is inside, margin is outside',
          simple: 'padding adds space between the border and the text. margin adds space outside the border, pushing other things away.',
          code: '.box {\n  padding: 18px;\n  margin: 18px;\n  background-color: #f0f0f0;\n}',
          input: '<div class="box">Space inside</div>',
          output: '18px inside the box, 18px outside the box',
          preview: '<div style="padding:18px;margin:8px;background-color:#f0f0f0;border:1px dashed #888">Space inside</div>',
          steps: [
            { line: 2, say: 'padding pushes the text 18px away from the box edge.', vars: 'padding = 18px', out: '(space inside)' },
            { line: 3, say: 'margin pushes other elements 18px away from the outside.', vars: 'margin = 18px', out: '(space outside)' }
          ],
          tryLabel: 'Change the inside space (px)',
          tryVal: '18',
          tryFn: (v) => ({ code: `.box {\n  padding: ${esc(v)}px;\n  margin: 18px;\n  background-color: #f0f0f0;\n}`, input: '<div class="box">Space inside</div>', output: v + 'px inside, 18px outside', preview: `<div style="padding:${esc(v)}px;margin:8px;background-color:#f0f0f0;border:1px dashed #888">Space inside</div>` })
        },
        {
          title: '4. Flexbox lines things up',
          simple: 'display: flex; puts child elements in a row. gap adds space between them. justify-content: center centers the row.',
          code: '.row {\n  display: flex;\n  gap: 10px;\n  justify-content: center;\n}',
          input: '<div class="row"><button>A</button><button>B</button></div>',
          output: 'Two buttons side by side with a 10px gap, centered',
          preview: '<div style="display:flex;gap:10px;justify-content:center"><button>A</button><button>B</button></div>',
          steps: [
            { line: 2, say: 'Turn the container into a flex row.', vars: 'display = flex', out: '(items in a row)' },
            { line: 3, say: 'Put 10px between the buttons.', vars: 'gap = 10px', out: '(gap added)' },
            { line: 4, say: 'Center the whole row.', vars: 'justify-content = center', out: 'A   B (centered)' }
          ],
          tryLabel: 'Change the gap (px)',
          tryVal: '10',
          tryFn: (v) => ({ code: `.row {\n  display: flex;\n  gap: ${esc(v)}px;\n  justify-content: center;\n}`, input: '<div class="row"><button>A</button><button>B</button></div>', output: 'Two buttons with ' + v + 'px gap', preview: `<div style="display:flex;gap:${esc(v)}px;justify-content:center"><button>A</button><button>B</button></div>` })
        }
      ]
    }
  };

  // ---------------------------------------------------------------------------
  // INTERACTIVE GAMES — no "pick the right answer" quizzes.
  // Players type real output, fill code blanks, assemble HTML lines, and apply CSS.
  // ---------------------------------------------------------------------------
  const GAMES = [
    {
      id: 'python',
      badge: 'PY',
      lang: 'Python',
      title: 'Python Playground',
      desc: 'Type what Python prints, fill in missing operators, and watch every line run.',
      how: 'Read the code, use the "Watch it run" playback if you need help, then type the output or tap a code piece to complete it.',
      challenges: [
        {
          type: 'output',
          title: 'Your first prediction',
          prompt: 'What will this code print? Type the exact output below.',
          code: 'print(2 + 3 * 4)',
          input: '(none)',
          answer: '14',
          hint: 'Multiplication (*) happens before addition (+). So 3 * 4 first, then add 2.',
          explain: 'Python follows normal math order: 3 * 4 = 12, then 2 + 12 = 14. print() shows the result.',
          steps: [
            { line: 1, say: 'First do the multiplication: 3 * 4 = 12.', vars: 'no variables', out: '(thinking...)' },
            { line: 1, say: 'Then add 2: 2 + 12 = 14. print() shows 14.', vars: 'result = 14', out: '14' }
          ]
        },
        {
          type: 'fill',
          title: 'Complete the division',
          prompt: 'Tap the missing piece so the program prints 3.',
          code: 'print(10 {{BLANK}} 3)',
          input: '(none)',
          goal: '3',
          chips: ['+', '-', '//', '*'],
          correct: '//',
          run: (fill) => String(eval('10 ' + fill + ' 3')),
          hint: 'You want 3, not 3.333... Which operator throws away the decimal part?',
          explain: '// is floor division: it divides and keeps only the whole number. 10 // 3 = 3.',
          steps: [
            { line: 1, say: '10 // 3 means "how many whole 3s fit inside 10?" → 3.', vars: '10 // 3 = 3', out: '3' }
          ]
        },
        {
          type: 'output',
          title: 'Join the words',
          prompt: 'A variable holds text. What does Python print?',
          code: 'name = "Ada"\nprint("Hello, " + name)',
          input: '(none)',
          answer: 'Hello, Ada',
          hint: 'The + sign glues "Hello, " and "Ada" together. Keep the comma and space.',
          explain: 'name stores "Ada". "Hello, " + name becomes "Hello, Ada", and print() shows it.',
          steps: [
            { line: 1, say: 'Save "Ada" in a box called name.', vars: 'name = "Ada"', out: '(nothing yet)' },
            { line: 2, say: 'Glue "Hello, " and "Ada" together.', vars: 'name = "Ada"', out: 'Hello, Ada' }
          ]
        },
        {
          type: 'fill',
          title: 'Finish the loop',
          prompt: 'Tap the number that makes this loop print exactly 0 then 1.',
          code: 'for i in range({{BLANK}}):\n    print(i)',
          input: '(none)',
          goal: '0\n1',
          chips: ['1', '2', '3'],
          correct: '2',
          run: (fill) => Array.from({ length: Number(fill) }, (_, i) => i).join('\n'),
          hint: 'range(n) counts 0, 1, ... up to n - 1. To stop after 1, what should n be?',
          explain: 'range(2) gives 0 and 1 (it never includes 2). The loop prints each number on its own line.',
          steps: [
            { line: 1, say: 'range(2) creates the numbers 0 and 1.', vars: 'i = 0', out: '(nothing yet)' },
            { line: 2, say: 'Print 0, then print 1. Loop ends.', vars: 'i = 0 → 1', out: '0\n1' }
          ]
        }
      ]
    },
    {
      id: 'javascript',
      badge: 'JS',
      lang: 'JavaScript',
      title: 'JavaScript Lab',
      desc: 'Complete real JavaScript snippets and see the browser console output live.',
      how: 'Tap a code piece to complete the program. The live output panel updates instantly; use "Watch it run" to see what happens line by line.',
      challenges: [
        {
          type: 'output',
          title: 'Number meets text',
          prompt: 'What appears in the console?',
          code: 'console.log(2 + "2");',
          input: '(none)',
          answer: '"22"',
          hint: 'When + sees text ("2"), it joins things as text instead of doing math. Include the quotes in your answer.',
          explain: '2 is turned into "2" and glued to "2", giving the text "22" (not the number 4).',
          steps: [
            { line: 1, say: 'One side is text, so JavaScript joins them: "2" + "2" = "22".', vars: 'type = string', out: '"22"' }
          ]
        },
        {
          type: 'fill',
          title: 'Build the array method',
          prompt: 'Tap the missing word so the program prints 3.',
          code: 'const nums = [1, 2, 3];\nconsole.log(nums.{{BLANK}});',
          input: '(none)',
          goal: '3',
          chips: ['length', 'size', 'count'],
          correct: 'length',
          run: (fill) => (fill === 'length' ? '3' : 'undefined'),
          hint: 'Arrays have a built-in property that tells you how many items they hold.',
          explain: '.length counts the items in an array. [1, 2, 3] has 3 items.',
          steps: [
            { line: 1, say: 'Store the list [1, 2, 3] in nums.', vars: 'nums = [1, 2, 3]', out: '(nothing yet)' },
            { line: 2, say: 'nums.length is 3.', vars: 'nums.length = 3', out: '3' }
          ]
        },
        {
          type: 'output',
          title: 'Updating a variable',
          prompt: 'What number is printed at the end?',
          code: 'let score = 5;\nscore += 4;\nconsole.log(score);',
          input: '(none)',
          answer: '9',
          hint: 'score += 4 means score = score + 4.',
          explain: 'score starts at 5, then 4 is added → 9. console.log(score) prints 9.',
          steps: [
            { line: 1, say: 'Create score and put 5 in it.', vars: 'score = 5', out: '(nothing yet)' },
            { line: 2, say: 'Add 4 to score: 5 + 4 = 9.', vars: 'score = 9', out: '(nothing yet)' },
            { line: 3, say: 'Print score.', vars: 'score = 9', out: '9' }
          ]
        },
        {
          type: 'fill',
          title: 'Use the function parameter',
          prompt: 'Tap the missing name so greet("Sam") prints "Hi Sam".',
          code: 'function greet(name) {\n  return "Hi " + {{BLANK}};\n}\nconsole.log(greet("Sam"));',
          input: 'greet("Sam")',
          goal: 'Hi Sam',
          chips: ['name', '"name"', 'Sam'],
          correct: 'name',
          run: (fill) => (fill === 'name' ? 'Hi Sam' : fill === '"name"' ? 'Hi name' : 'Hi undefined'),
          hint: 'Inside the function, the value passed in lives in the parameter called name (without quotes).',
          explain: '"Sam" is passed into greet, so name becomes "Sam". "Hi " + name gives "Hi Sam".',
          steps: [
            { line: 1, say: 'Define a recipe with a parameter named name.', vars: 'recipe = greet', out: '(nothing yet)' },
            { line: 4, say: 'Call greet("Sam"), so name = "Sam".', vars: 'name = "Sam"', out: '(nothing yet)' },
            { line: 2, say: 'Return "Hi " + name → "Hi Sam".', vars: 'name = "Sam"', out: 'Hi Sam' }
          ]
        }
      ]
    },
    {
      id: 'html',
      badge: 'HTML',
      lang: 'HTML',
      title: 'HTML Page Builder',
      desc: 'Tap real HTML blocks in order and watch your web page appear live.',
      how: 'Tap the code blocks on the right to add them to your page in the right order. Tap a block in "Your code" to remove it. The preview updates live.',
      challenges: [
        {
          type: 'build',
          title: 'Make a big heading',
          prompt: 'Build a page that shows a big heading saying "Hello World".',
          goal: 'Goal: a large <h1> heading with the text Hello World',
          lines: [
            { id: 'h1', text: '<h1>Hello World</h1>', correct: true },
            { id: 'p', text: '<p>Hello World</p>', correct: false },
            { id: 'h2', text: '<h1>Goodbye</h1>', correct: false },
            { id: 'title', text: '<title>Hello World</title>', correct: false }
          ],
          answer: ['h1'],
          explain: '<h1> is the biggest heading tag. <p> makes normal paragraph text, and <title> only shows in the browser tab.',
          steps: [
            { line: 1, say: '<h1> opens a big heading, then "Hello World", then </h1> closes it.', vars: 'tag = h1', out: 'Hello World (big heading)' }
          ]
        },
        {
          type: 'build',
          title: 'Add a clickable link',
          prompt: 'Build a link that says "Visit" and points to https://example.com.',
          goal: 'Goal: clickable word "Visit" that opens example.com',
          lines: [
            { id: 'a', text: '<a href="https://example.com">Visit</a>', correct: true },
            { id: 'link', text: '<link href="https://example.com">Visit</link>', correct: false },
            { id: 'url', text: '<url href="https://example.com">Visit</url>', correct: false },
            { id: 'href', text: '<href>Visit</href>', correct: false }
          ],
          answer: ['a'],
          explain: 'The anchor tag <a> with href="..." creates a clickable link. <link> is only for loading stylesheets.',
          steps: [
            { line: 1, say: 'href is the destination; "Visit" is the text people click.', vars: 'href = example.com', out: 'Visit (clickable)' }
          ]
        },
        {
          type: 'build',
          title: 'Show a picture with alt text',
          prompt: 'Build an image that shows a cat and has alt text "A cat".',
          goal: 'Goal: a picture of a cat with description "A cat"',
          lines: [
            { id: 'img', text: `<img src="${CAT_SVG}" alt="A cat">`, correct: true },
            { id: 'image', text: '<image src="cat.png" alt="A cat">', correct: false },
            { id: 'picture', text: '<picture src="cat.png">A cat</picture>', correct: false },
            { id: 'media', text: '<media src="cat.png" alt="A cat">', correct: false }
          ],
          answer: ['img'],
          explain: '<img> is the real image tag. src is the picture file, and alt describes it for accessibility.',
          steps: [
            { line: 1, say: 'src loads the picture; alt is the description.', vars: 'alt = "A cat"', out: 'Picture of a cat' }
          ]
        },
        {
          type: 'build',
          title: 'Build a bulleted list in order',
          prompt: 'Tap these lines in the correct order to make a bulleted list with Apple and Banana.',
          goal: 'Goal: a bulleted list with two items: Apple, Banana',
          lines: [
            { id: 'open', text: '<ul>', correct: true },
            { id: 'a', text: '<li>Apple</li>', correct: true },
            { id: 'b', text: '<li>Banana</li>', correct: true },
            { id: 'close', text: '</ul>', correct: true },
            { id: 'ol', text: '<ol>', correct: false },
            { id: 'olclose', text: '</ol>', correct: false }
          ],
          answer: ['open', 'a', 'b', 'close'],
          explain: '<ul> opens an unordered (bulleted) list, each <li> is one item, and </ul> closes it. <ol> would make numbered items.',
          steps: [
            { line: 1, say: '<ul> starts a bulleted list.', vars: 'list = bullets', out: '(list started)' },
            { line: 2, say: '<li>Apple</li> adds the first bullet.', vars: 'items = 1', out: '• Apple' },
            { line: 3, say: '<li>Banana</li> adds the second bullet.', vars: 'items = 2', out: '• Apple\n• Banana' },
            { line: 4, say: '</ul> closes the list.', vars: 'list = complete', out: '• Apple\n• Banana' }
          ]
        }
      ]
    },
    {
      id: 'css',
      badge: 'CSS',
      lang: 'CSS',
      title: 'CSS Style Lab',
      desc: 'Tap CSS rules to style a box and match the target. See the result instantly.',
      how: 'Compare the Target box with Your box. Tap CSS rules to add or remove them until your box matches the target.',
      challenges: [
        {
          type: 'lab',
          title: 'Make the text red',
          prompt: 'Which CSS rule turns the text red? Tap rules to apply them to your box.',
          goal: 'Target: the word "Hello" is red (#e5484d)',
          sample: 'Hello',
          targetCss: 'color: #e5484d;',
          chips: [
            { css: 'color: #e5484d;', correct: true },
            { css: 'background-color: #e5484d;', correct: false },
            { css: 'font-color: red;', correct: false },
            { css: 'text-color: red;', correct: false }
          ],
          answer: ['color: #e5484d;'],
          explain: 'color: changes the text color. background-color: changes the color behind the text.',
          steps: [
            { line: 1, say: 'color: #e5484d; paints the letters red.', vars: 'color = #e5484d', out: 'Red "Hello"' }
          ]
        },
        {
          type: 'lab',
          title: 'Big and bold',
          prompt: 'Make the text big (28px) and bold, just like the target.',
          goal: 'Target: "Hello" is 28px and bold',
          sample: 'Hello',
          targetCss: 'font-size: 28px; font-weight: bold;',
          chips: [
            { css: 'font-size: 28px;', correct: true },
            { css: 'font-weight: bold;', correct: true },
            { css: 'font-style: bold;', correct: false },
            { css: 'size: 28px;', correct: false }
          ],
          answer: ['font-size: 28px;', 'font-weight: bold;'],
          explain: 'font-size sets how big text is; font-weight: bold; makes it thick. font-style is for italic.',
          steps: [
            { line: 1, say: 'font-size: 28px; makes the letters bigger.', vars: 'font-size = 28px', out: 'Big text' },
            { line: 2, say: 'font-weight: bold; makes the letters thicker.', vars: 'font-weight = bold', out: 'Big bold text' }
          ]
        },
        {
          type: 'lab',
          title: 'Style a rounded blue box',
          prompt: 'Give the box a blue background, rounded corners, and space inside.',
          goal: 'Target: blue box, rounded corners, space inside',
          sample: 'Styled box',
          targetCss: 'background-color: #2965f1; color: #ffffff; border-radius: 14px; padding: 18px;',
          chips: [
            { css: 'background-color: #2965f1;', correct: true },
            { css: 'color: #ffffff;', correct: true },
            { css: 'border-radius: 14px;', correct: true },
            { css: 'padding: 18px;', correct: true },
            { css: 'margin: 18px;', correct: false },
            { css: 'border-round: 14px;', correct: false }
          ],
          answer: ['background-color: #2965f1;', 'color: #ffffff;', 'border-radius: 14px;', 'padding: 18px;'],
          explain: 'background-color fills the box, color makes the text readable, border-radius rounds corners, and padding adds space inside (margin is outside).',
          steps: [
            { line: 1, say: 'Paint the box blue and the letters white.', vars: 'background = blue', out: 'Blue box' },
            { line: 2, say: 'Round the corners and add space inside.', vars: 'radius = 14px, padding = 18px', out: 'Rounded blue box' }
          ]
        },
        {
          type: 'lab',
          title: 'Center the text',
          prompt: 'Center the text horizontally inside the box.',
          goal: 'Target: "Centered" sits in the middle of the box',
          sample: 'Centered',
          targetCss: 'text-align: center; background-color: #f0f0f0; padding: 14px;',
          chips: [
            { css: 'text-align: center;', correct: true },
            { css: 'align-text: center;', correct: false },
            { css: 'text-position: middle;', correct: false },
            { css: 'center: true;', correct: false }
          ],
          answer: ['text-align: center;'],
          explain: 'text-align: center; centers text inside its box. There is no "align-text" property in CSS.',
          steps: [
            { line: 1, say: 'text-align: center; moves the text to the middle of the box.', vars: 'text-align = center', out: 'Centered text' }
          ]
        }
      ]
    }
  ];

  // ---------------------------------------------------------------------------
  // Engine / UI
  // ---------------------------------------------------------------------------
  const overlay = document.getElementById('gameOverlay');
  const grid = document.getElementById('gamesGrid');
  const bodyEl = document.getElementById('gameBody');
  const titleEl = document.getElementById('gameTitle');
  const subtitleEl = document.getElementById('gameSubtitle');
  const langBadge = document.getElementById('gameLangBadge');
  const progressFill = document.getElementById('gameProgressFill');
  const progressText = document.getElementById('gameProgressText');
  if (!overlay || !grid || !bodyEl) return;

  let stepTimer = null;
  let view = null; // { kind:'game', gameIndex, index, score, answered, selected, tries, hintShown }
                   // { kind:'notes', langIndex, noteIndex, tryVal }

  function bestKey(id) { return 'netlearn_game_best_' + id; }
  function doneKey(id) { return 'netlearn_game_done_' + id; }
  function getBest(id) {
    const n = Number(localStorage.getItem(bestKey(id)));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  function setBest(id, score) {
    if (score > getBest(id)) {
      try { localStorage.setItem(bestKey(id), String(score)); } catch {}
    }
  }
  function getDone(id) {
    try { return Number(localStorage.getItem(doneKey(id))) || 0; } catch { return 0; }
  }
  function setDone(id, count) {
    try { localStorage.setItem(doneKey(id), String(count)); } catch {}
  }

  function stopSteps() {
    if (stepTimer) { clearInterval(stepTimer); stepTimer = null; }
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function tabsHtml(active) {
    return `<div class="game-tabs">
      <button type="button" class="game-tab ${active === 'play' ? 'active' : ''}" data-action="mode-play">Play game</button>
      <button type="button" class="game-tab ${active === 'notes' ? 'active' : ''}" data-action="mode-notes">Easy notes &amp; live examples</button>
    </div>`;
  }

  function codeHtml(code, activeLine = -1, blankText = null) {
    const lines = String(code).split('\n');
    return `<div class="game-code-lines">${lines.map((raw, i) => {
      let html = esc(raw);
      if (blankText !== null && raw.includes('{{BLANK}}')) {
        html = html.replace('{{BLANK}}', `<span class="code-blank ${blankText ? 'filled' : ''}">${blankText ? esc(blankText) : 'tap a piece below'}</span>`);
      }
      return `<div class="game-code-line ${activeLine === i + 1 ? 'active' : ''}" data-line="${i + 1}"><span class="game-ln">${i + 1}</span><span class="game-lc">${html || ' '}</span></div>`;
    }).join('')}</div>`;
  }

  function ioHtml(input, output, outputId = '') {
    return `<div class="live-io">
      <div class="io-box">
        <span class="io-label">Input</span>
        <pre class="io-pre">${esc(input || '(none)')}</pre>
      </div>
      <div class="io-box io-out">
        <span class="io-label">Output</span>
        <pre class="io-pre" ${outputId ? `id="${outputId}"` : ''}>${esc(output === '' || output == null ? '(waiting...)' : output)}</pre>
      </div>
    </div>`;
  }

  function stepPanelHtml() {
    return `<div class="step-panel hidden" id="stepPanel">
      <div class="step-head"><span class="step-badge">▶ Live walkthrough</span><button type="button" class="btn btn-ghost-dark btn-small" data-action="stop-steps">Stop</button></div>
      <div class="step-say" id="stepSay"></div>
      <div class="step-vars" id="stepVars"></div>
    </div>`;
  }

  function runSteps(steps, codeLines) {
    stopSteps();
    const panel = document.getElementById('stepPanel');
    const say = document.getElementById('stepSay');
    const vars = document.getElementById('stepVars');
    const outEl = document.getElementById('liveOutput');
    if (!panel || !say || !vars) return;
    panel.classList.remove('hidden');
    let i = 0;
    const show = () => {
      const s = steps[i];
      if (!s) { stopSteps(); panel.querySelector('[data-action="stop-steps"]').textContent = 'Replay'; return; }
      say.textContent = s.say;
      vars.textContent = s.vars ? `Variables: ${s.vars}` : '';
      if (outEl) outEl.textContent = s.out || '(nothing printed yet)';
      bodyEl.querySelectorAll('.game-code-line').forEach(l => l.classList.toggle('active', Number(l.dataset.line) === Number(s.line)));
      i += 1;
      if (i >= steps.length) {
        stepTimer = setTimeout(() => { stopSteps(); panel.querySelector('[data-action="stop-steps"]').textContent = 'Replay'; }, 1400);
      }
    };
    show();
    if (steps.length > 1) stepTimer = setInterval(show, 1500);
  }

  function renderCards() {
    grid.innerHTML = GAMES.map((g, i) => {
      const best = getBest(g.id);
      const done = getDone(g.id);
      return `
        <div class="game-card ${g.id}">
          <span class="game-card-icon">${esc(g.badge)}</span>
          <h4>${esc(g.title)}</h4>
          <p>${esc(g.desc)}</p>
          <div class="game-card-footer">
            <span class="game-card-meta">${g.challenges.length} challenges${best ? ` • Best ${best}/${g.challenges.length}` : ' • Beginner'}${done ? ` • ${done} done` : ''}</span>
          </div>
          <div class="game-card-buttons">
            <button type="button" class="btn btn-white btn-small" data-play="${i}">Play →</button>
            <button type="button" class="btn btn-ghost-dark btn-small" data-notes="${i}">Notes</button>
          </div>
        </div>`;
    }).join('');
    grid.querySelectorAll('[data-play]').forEach(b => b.addEventListener('click', () => openGame(Number(b.dataset.play), 'play')));
    grid.querySelectorAll('[data-notes]').forEach(b => b.addEventListener('click', () => openGame(Number(b.dataset.notes), 'notes')));
  }

  function headerInfo(g, mode) {
    langBadge.textContent = g.badge;
    langBadge.className = 'game-lang-badge game-lang-' + g.id;
    titleEl.textContent = g.title;
    subtitleEl.textContent = mode === 'notes' ? `${g.lang} • simple notes with live examples` : `${g.lang} • ${g.challenges.length} hands-on challenges`;
  }

  function setProgress(done, total, label) {
    progressFill.style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
    progressText.textContent = label || `${done} / ${total}`;
  }

  function openGame(index, mode = 'play') {
    stopSteps();
    const g = GAMES[index];
    if (!g) return;
    view = { kind: mode === 'notes' ? 'notes' : 'game', gameIndex: index, index: 0, score: 0, answered: false, selected: [], tries: 0, hintShown: false, noteIndex: 0, tryVal: '' };
    if (view.kind === 'notes') {
      const first = NOTES[g.id].lessons[0];
      view.tryVal = first.tryVal;
    }
    headerInfo(g, view.kind);
    overlay.classList.add('show');
    overlay.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    renderView();
  }

  function closeGame() {
    stopSteps();
    overlay.classList.remove('show');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    view = null;
    renderCards();
  }

  function renderView() {
    if (!view) return;
    const g = GAMES[view.gameIndex];
    if (view.kind === 'notes') renderNotes(g);
    else renderChallenge(g);
  }

  // ------------------------------ GAME CHALLENGES -----------------------------
  function renderChallenge(g) {
    if (view.index >= g.challenges.length) { renderResult(g); return; }
    const c = g.challenges[view.index];
    view.answered = false;
    view.selected = [];
    view.tries = 0;
    view.hintShown = false;
    setProgress(view.index, g.challenges.length);

    let area = '';
    let actionLabel = 'Check answer';

    if (c.type === 'output') {
      area = `
        <p class="game-question-label">Challenge ${view.index + 1} of ${g.challenges.length} • Type the output</p>
        <h4 class="game-prompt">${esc(c.prompt)}</h4>
        <div class="live-panel">
          <div class="live-panel-head">Code</div>
          ${codeHtml(c.code)}
          ${ioHtml(c.input, '(type your answer below)', 'liveOutput')}
        </div>
        <div class="step-panel hidden" id="stepPanel">
          <div class="step-head"><span class="step-badge">▶ Live walkthrough</span><button type="button" class="btn btn-ghost-dark btn-small" data-action="stop-steps">Stop</button></div>
          <div class="step-say" id="stepSay"></div>
          <div class="step-vars" id="stepVars"></div>
        </div>
        <div class="game-tools">
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="watch">▶ Watch it run</button>
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="hint">💡 Hint</button>
        </div>
        <div class="game-feedback hidden" id="gameFeedback"></div>
        <div class="answer-row">
          <input type="text" id="outputAnswer" class="answer-input" placeholder="Type the exact output..." autocomplete="off" spellcheck="false" />
          <button type="button" class="btn btn-white btn-small" data-action="check">Check answer</button>
        </div>
        <p class="game-tip">New to coding? Tap <strong>Watch it run</strong> to see each line explained, or open <strong>Easy notes</strong> above.</p>`;
    } else if (c.type === 'fill') {
      area = `
        <p class="game-question-label">Challenge ${view.index + 1} of ${g.challenges.length} • Complete the code</p>
        <h4 class="game-prompt">${esc(c.prompt)}</h4>
        <div class="live-panel">
          <div class="live-panel-head">Code</div>
          ${codeHtml(c.code, -1, '')}
          ${ioHtml(c.input, '(tap a piece to see the output)', 'liveOutput')}
        </div>
        <div class="step-panel hidden" id="stepPanel">
          <div class="step-head"><span class="step-badge">▶ Live walkthrough</span><button type="button" class="btn btn-ghost-dark btn-small" data-action="stop-steps">Stop</button></div>
          <div class="step-say" id="stepSay"></div>
          <div class="step-vars" id="stepVars"></div>
        </div>
        <div class="game-question-label" style="margin-top:14px">Tap a code piece to put it in the blank</div>
        <div class="chip-row">${c.chips.map(ch => `<button type="button" class="code-chip" data-chip="${esc(ch)}">${esc(ch)}</button>`).join('')}</div>
        <div class="game-tools">
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="watch">▶ Watch it run</button>
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="hint">💡 Hint</button>
        </div>
        <div class="game-feedback hidden" id="gameFeedback"></div>`;
      actionLabel = 'Run & check';
    } else if (c.type === 'build') {
      area = `
        <p class="game-question-label">Challenge ${view.index + 1} of ${g.challenges.length} • Build the page</p>
        <h4 class="game-prompt">${esc(c.prompt)}</h4>
        <p class="game-goal">${esc(c.goal)}</p>
        <div class="build-layout">
          <div>
            <div class="live-panel-head">Your code <span class="muted">(tap to remove)</span></div>
            <div class="builder-slot" id="builderSlot"><span class="builder-empty">Tap blocks below to build your page...</span></div>
          </div>
          <div>
            <div class="live-panel-head">Live preview</div>
            <iframe class="game-preview" id="htmlPreview" sandbox="" srcdoc="${esc('')}"></iframe>
          </div>
        </div>
        <div class="game-question-label" style="margin-top:14px">Code blocks ${g.id === 'html' && c.answer.length > 1 ? '(tap in the right order)' : '(tap the right block)'}</div>
        <div class="block-row" id="blockRow">${shuffle(c.lines).map(l => `<button type="button" class="code-block" data-line-id="${esc(l.id)}">${esc(l.text)}</button>`).join('')}</div>
        <div class="step-panel hidden" id="stepPanel">
          <div class="step-head"><span class="step-badge">▶ Live walkthrough</span><button type="button" class="btn btn-ghost-dark btn-small" data-action="stop-steps">Stop</button></div>
          <div class="step-say" id="stepSay"></div>
          <div class="step-vars" id="stepVars"></div>
        </div>
        <div class="game-tools">
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="watch">▶ Watch it run</button>
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="hint">💡 Hint</button>
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="clear-build">Clear</button>
        </div>
        <div class="game-feedback hidden" id="gameFeedback"></div>`;
      actionLabel = 'Run & check';
    } else if (c.type === 'lab') {
      area = `
        <p class="game-question-label">Challenge ${view.index + 1} of ${g.challenges.length} • Style lab</p>
        <h4 class="game-prompt">${esc(c.prompt)}</h4>
        <p class="game-goal">${esc(c.goal)}</p>
        <div class="lab-grid">
          <div class="lab-card"><span class="io-label">Target</span><div class="lab-stage"><div class="lab-sample" style="${esc(c.targetCss)}">${esc(c.sample)}</div></div></div>
          <div class="lab-card"><span class="io-label">Your box</span><div class="lab-stage"><div class="lab-sample" id="labMine">${esc(c.sample)}</div></div></div>
        </div>
        <div class="game-question-label" style="margin-top:14px">Your CSS rules (tap to add / remove)</div>
        <div class="chip-row" id="cssChips">${c.chips.map(ch => `<button type="button" class="code-chip" data-css="${esc(ch.css)}">${esc(ch.css)}</button>`).join('')}</div>
        <div class="live-panel" style="margin-top:12px"><div class="live-panel-head">Your code</div>${codeHtml('', -1)}<pre class="game-code-static" id="cssCode">/* tap CSS rules above */</pre></div>
        <div class="step-panel hidden" id="stepPanel">
          <div class="step-head"><span class="step-badge">▶ Live walkthrough</span><button type="button" class="btn btn-ghost-dark btn-small" data-action="stop-steps">Stop</button></div>
          <div class="step-say" id="stepSay"></div>
          <div class="step-vars" id="stepVars"></div>
        </div>
        <div class="game-tools">
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="watch">▶ Watch it run</button>
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="hint">💡 Hint</button>
        </div>
        <div class="game-feedback hidden" id="gameFeedback"></div>`;
      actionLabel = 'Run & check';
    }

    bodyEl.innerHTML = `${tabsHtml('play')}
      <div class="game-how">${esc(g.how)}</div>
      ${area}
      <div class="game-actions" id="gameActions">
        <button type="button" class="btn btn-white btn-small" data-action="check">${actionLabel}</button>
        <button type="button" class="btn btn-ghost-dark btn-small hidden" id="gameNextBtn" data-action="next">${view.index + 1 >= g.challenges.length ? 'See results' : 'Next challenge →'}</button>
      </div>`;
    updateBuildPreview(c);
  }

  function normalized(s) {
    return String(s ?? '').replace(/\r\n/g, '\n').split('\n').map(l => l.trimEnd()).join('\n').trim().replace(/\n{3,}/g, '\n\n');
  }

  function showFeedback(ok, title, text, showNext = true) {
    stopSteps();
    const fb = document.getElementById('gameFeedback');
    if (fb) {
      fb.classList.remove('hidden', 'ok', 'bad');
      fb.classList.add(ok ? 'ok' : 'bad');
      fb.innerHTML = `<strong>${ok ? '✅ ' : '💡 '}${esc(title)}</strong>${esc(text)}`;
    }
    const next = document.getElementById('gameNextBtn');
    if (next && showNext) next.classList.remove('hidden');
  }

  function checkChallenge() {
    if (!view || view.kind !== 'game' || view.answered) return;
    const g = GAMES[view.gameIndex];
    const c = g.challenges[view.index];
    let ok = false;

    if (c.type === 'output') {
      const val = document.getElementById('outputAnswer')?.value || '';
      if (!val.trim()) { showFeedback(false, 'Type an answer first', 'Look at the code above, or tap "Watch it run" to see what happens.', false); return; }
      view.tries += 1;
      ok = normalized(val) === normalized(c.answer);
      const outEl = document.getElementById('liveOutput');
      if (outEl) outEl.textContent = c.answer;
      if (ok) {
        view.answered = true;
        view.score += 1;
        showFeedback(true, 'Correct! You ran it in your head.', c.explain);
      } else {
        showFeedback(false, `Not quite (try ${view.tries})`, view.tries >= 2 ? `The real output is:\n${c.answer}\n\n${c.explain}` : `${c.hint}\n\nYou can try again, or tap "Watch it run".`, view.tries >= 2);
        if (view.tries >= 2) { view.answered = true; }
      }
    } else if (c.type === 'fill') {
      const fill = view.selected[0];
      if (!fill) { showFeedback(false, 'Tap a code piece first', 'Put one piece into the blank, then run the code.', false); return; }
      view.tries += 1;
      const out = c.run(fill);
      const outEl = document.getElementById('liveOutput');
      if (outEl) outEl.textContent = out;
      const codeLine = bodyEl.querySelector('.code-blank');
      if (codeLine) { codeLine.textContent = fill; codeLine.classList.add('filled'); }
      ok = fill === c.correct;
      if (ok) {
        view.answered = true;
        view.score += 1;
        showFeedback(true, 'Correct! The program works.', c.explain);
      } else {
        showFeedback(false, 'That gave a different output', `Your code printed "${out}", but the goal is "${c.goal}". ${c.hint}`, false);
      }
    } else if (c.type === 'build') {
      const chosen = view.selected;
      if (!chosen.length) { showFeedback(false, 'Build something first', 'Tap the code blocks to add them to your page.', false); return; }
      view.tries += 1;
      ok = c.answer.every((id, i) => chosen[i] === id) && chosen.length === c.answer.length;
      if (ok) {
        view.answered = true;
        view.score += 1;
        showFeedback(true, 'Page built! You wrote real HTML.', c.explain);
      } else {
        showFeedback(false, 'Not quite yet', c.answer.length === 1
          ? 'Look at the goal and try a different block. A heading uses <h1>, a link uses <a>, an image uses <img>.'
          : 'Check the order: open the list first, then each item, then close the list. Tap a line in "Your code" to remove it.');
      }
    } else if (c.type === 'lab') {
      if (!view.selected.length) { showFeedback(false, 'Add some CSS rules first', 'Tap rules above to see your box change.', false); return; }
      view.tries += 1;
      const chosen = view.selected;
      ok = c.answer.every(rule => chosen.includes(rule));
      if (ok) {
        view.answered = true;
        view.score += 1;
        showFeedback(true, 'Styled! Your box matches the target.', c.explain);
      } else {
        showFeedback(false, 'Your box does not match yet', 'Compare "Target" and "Your box". Tap the right CSS rules to add them.');
      }
    }

    if (ok) {
      const done = Math.max(getDone(g.id), view.index + 1);
      setDone(g.id, done);
      setBest(g.id, view.score);
    }
  }

  function updateBuildPreview(c) {
    if (c.type === 'fill') {
      const filled = view.selected[0];
      bodyEl.querySelectorAll('.code-blank').forEach(el => { el.textContent = filled || 'tap a piece below'; el.classList.toggle('filled', !!filled); });
      const outEl = document.getElementById('liveOutput');
      if (outEl) outEl.textContent = filled ? c.run(filled) : '(tap a piece to see the output)';
      bodyEl.querySelectorAll('.code-chip').forEach(b => b.classList.toggle('selected', view.selected[0] === b.dataset.chip));
    } else if (c.type === 'build') {
      const slot = document.getElementById('builderSlot');
      const frame = document.getElementById('htmlPreview');
      const chosenLines = view.selected.map(id => c.lines.find(l => l.id === id)?.text || '').filter(Boolean);
      if (slot) {
        slot.innerHTML = chosenLines.length
          ? chosenLines.map((t, i) => `<button type="button" class="builder-line" data-remove-index="${i}">${esc(t)}</button>`).join('')
          : '<span class="builder-empty">Tap blocks below to build your page...</span>';
        slot.querySelectorAll('[data-remove-index]').forEach(b => b.addEventListener('click', () => {
          view.selected.splice(Number(b.dataset.removeIndex), 1);
          updateBuildPreview(c);
        }));
      }
      if (frame) frame.srcdoc = `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:10px;margin:0;color:inherit;background:#fff">${chosenLines.join('\n')}</body></html>`;
      bodyEl.querySelectorAll('.code-block').forEach(b => b.classList.toggle('used', view.selected.includes(b.dataset.lineId)));
    } else if (c.type === 'lab') {
      const css = view.selected.join(' ');
      const mine = document.getElementById('labMine');
      if (mine) mine.setAttribute('style', css || 'background-color: var(--bg-elev-2); padding: 14px; border-radius: 10px;');
      const code = document.getElementById('cssCode');
      if (code) code.textContent = view.selected.length ? `.box {\n  ${view.selected.join('\n  ')}\n}` : '/* tap CSS rules above */';
      bodyEl.querySelectorAll('.code-chip').forEach(b => b.classList.toggle('selected', view.selected.includes(b.dataset.css)));
    }
  }

  function nextChallenge() {
    if (!view || view.kind !== 'game') return;
    stopSteps();
    view.index += 1;
    view.selected = [];
    renderView();
  }

  function renderResult(g) {
    stopSteps();
    setProgress(g.challenges.length, g.challenges.length, 'Complete');
    setBest(g.id, view.score);
    const total = g.challenges.length;
    const pct = Math.round((view.score / total) * 100);
    let emoji = '🌱', heading = 'Good start!';
    if (pct === 100) { emoji = '🏆'; heading = 'Perfect score!'; }
    else if (pct >= 75) { emoji = '🎉'; heading = 'Great job!'; }
    else if (pct >= 50) { emoji = '💪'; heading = 'Nice effort!'; }
    bodyEl.innerHTML = `${tabsHtml('play')}
      <div class="game-result">
        <div class="game-result-emoji">${emoji}</div>
        <h4>${heading}</h4>
        <p>You finished <strong>${esc(g.title)}</strong>. Read the easy notes to learn more, then play again!</p>
        <div class="game-result-stats">
          <div class="game-stat"><strong>${view.score}/${total}</strong><span>Score</span></div>
          <div class="game-stat"><strong>${pct}%</strong><span>Accuracy</span></div>
          <div class="game-stat"><strong>${view.score * 10} XP</strong><span>Earned</span></div>
        </div>
        <div class="game-actions" style="justify-content:center">
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="mode-notes">Read notes</button>
          <button type="button" class="btn btn-white btn-small" data-action="replay">Play again</button>
          <button type="button" class="btn btn-ghost-dark btn-small" data-action="back-home">Back to games</button>
        </div>
      </div>`;
  }

  // ------------------------------ EASY NOTES ----------------------------------
  function renderNotes(g) {
    stopSteps();
    const N = NOTES[g.id];
    const note = N.lessons[view.noteIndex];
    const live = note.tryFn(view.tryVal);
    setProgress(view.noteIndex + 1, N.lessons.length, `${view.noteIndex + 1} / ${N.lessons.length}`);

    bodyEl.innerHTML = `${tabsHtml('notes')}
      <p class="game-question-label">${esc(N.intro)}</p>
      <div class="note-tabs">${N.lessons.map((l, i) => `<button type="button" class="note-tab ${i === view.noteIndex ? 'active' : ''}" data-note="${i}">${esc(l.title)}</button>`).join('')}</div>
      <h4 class="game-prompt">${esc(note.title)}</h4>
      <p class="note-simple">${esc(note.simple)}</p>
      <div class="live-panel">
        <div class="live-panel-head">Code (top)</div>
        ${codeHtml(live.code)}
        <div class="io-grid">
          <div class="io-box">
            <span class="io-label">Input</span>
            <pre class="io-pre">${esc(live.input || '(none)')}</pre>
          </div>
          <div class="io-box io-out">
            <span class="io-label">Output / Result</span>
            <pre class="io-pre" id="liveOutput">${esc(live.output)}</pre>
          </div>
        </div>
        ${note.preview || live.preview ? `<div class="note-preview"><span class="io-label">Live preview</span><iframe class="game-preview" sandbox="" srcdoc="${esc('<style>body{font-family:system-ui,sans-serif;padding:12px;margin:0;color:inherit;background:#fff}</style>' + (live.preview || note.preview))}"></iframe></div>` : ''}
      </div>
      <div class="step-panel hidden" id="stepPanel">
        <div class="step-head"><span class="step-badge">▶ Live walkthrough (like a short video)</span><button type="button" class="btn btn-ghost-dark btn-small" data-action="stop-steps">Stop</button></div>
        <div class="step-say" id="stepSay"></div>
        <div class="step-vars" id="stepVars"></div>
      </div>
      <div class="game-tools">
        <button type="button" class="btn btn-white btn-small" data-action="watch">▶ Watch it run</button>
      </div>
      <div class="try-box">
        <label for="noteTryInput">${esc(note.tryLabel)} — try it and watch the output change:</label>
        <input type="text" id="noteTryInput" value="${esc(view.tryVal)}" maxlength="60" autocomplete="off" />
      </div>
      <div class="game-actions">
        ${view.noteIndex > 0 ? '<button type="button" class="btn btn-ghost-dark btn-small" data-action="note-prev">← Previous note</button>' : ''}
        ${view.noteIndex + 1 < N.lessons.length ? '<button type="button" class="btn btn-white btn-small" data-action="note-next">Next note →</button>' : '<button type="button" class="btn btn-white btn-small" data-action="mode-play">Play this game →</button>'}
      </div>`;

    const inp = document.getElementById('noteTryInput');
    inp?.addEventListener('input', () => {
      view.tryVal = inp.value;
      const res = note.tryFn(view.tryVal);
      const lines = bodyEl.querySelectorAll('.game-code-line .game-lc');
      res.code.split('\n').forEach((line, i) => { if (lines[i]) lines[i].textContent = line || ' '; });
      const io = bodyEl.querySelectorAll('.io-pre');
      if (io[0]) io[0].textContent = res.input || '(none)';
      if (io[1]) io[1].textContent = res.output;
      const frame = bodyEl.querySelector('.note-preview iframe');
      if (frame && (res.preview || note.preview)) frame.srcdoc = `<style>body{font-family:system-ui,sans-serif;padding:12px;margin:0;color:inherit;background:#fff}</style>${res.preview || note.preview}`;
    });
  }

  // ------------------------------ EVENT HANDLING ------------------------------
  bodyEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || !view) return;
    const action = btn.dataset.action;
    const g = GAMES[view.gameIndex];

    if (action === 'mode-play') { openGame(view.gameIndex, 'play'); return; }
    if (action === 'mode-notes') { openGame(view.gameIndex, 'notes'); return; }
    if (action === 'back-home') { closeGame(); return; }
    if (action === 'replay') { openGame(view.gameIndex, 'play'); return; }
    if (action === 'check') { checkChallenge(); return; }
    if (action === 'next') { nextChallenge(); return; }
    if (action === 'stop-steps') {
      const wasStopped = !stepTimer;
      stopSteps();
      if (wasStopped) watchCurrent();
      else {
        bodyEl.querySelectorAll('.game-code-line').forEach(l => l.classList.remove('active'));
        const outEl = document.getElementById('liveOutput');
        if (outEl && view.kind === 'notes') outEl.textContent = NOTES[g.id].lessons[view.noteIndex].tryFn(view.tryVal).output;
      }
      return;
    }
    if (action === 'watch') { watchCurrent(); return; }
    if (action === 'hint') {
      showFeedback(false, 'Hint', g.challenges[view.index].hint, false);
      return;
    }
    if (action === 'clear-build') { view.selected = []; updateBuildPreview(g.challenges[view.index]); return; }
    if (action === 'note-prev') { view.noteIndex -= 1; view.tryVal = NOTES[g.id].lessons[view.noteIndex].tryVal; renderNotes(g); return; }
    if (action === 'note-next') { view.noteIndex += 1; view.tryVal = NOTES[g.id].lessons[view.noteIndex].tryVal; renderNotes(g); return; }
    if (btn.dataset.note !== undefined) {
      view.noteIndex = Number(btn.dataset.note);
      view.tryVal = NOTES[g.id].lessons[view.noteIndex].tryVal;
      renderNotes(g);
      return;
    }
    if ((btn.dataset.chip !== undefined || btn.dataset.css !== undefined) && view.kind === 'game') {
      const c = g.challenges[view.index];
      if (c.type === 'fill') {
        view.selected = [btn.dataset.chip];
        updateBuildPreview(c);
      } else if (c.type === 'lab') {
        const val = btn.dataset.css;
        if (view.selected.includes(val)) view.selected = view.selected.filter(x => x !== val);
        else view.selected.push(val);
        updateBuildPreview(c);
      }
      return;
    }
    if (btn.dataset.lineId !== undefined && view.kind === 'game') {
      const c = g.challenges[view.index];
      if (c.type === 'build' && !view.selected.includes(btn.dataset.lineId)) {
        view.selected.push(btn.dataset.lineId);
        updateBuildPreview(c);
      }
    }
  });

  function watchCurrent() {
    if (!view) return;
    if (view.kind === 'notes') {
      const g = GAMES[view.gameIndex];
      const note = NOTES[g.id].lessons[view.noteIndex];
      runSteps(note.steps || [], note.code.split('\n'));
    } else {
      const c = GAMES[view.gameIndex].challenges[view.index];
      runSteps(c.steps || [], c.code ? c.code.split('\n') : []);
    }
  }

  bodyEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'outputAnswer') { e.preventDefault(); checkChallenge(); }
  });

  document.getElementById('gameCloseBtn')?.addEventListener('click', closeGame);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeGame(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('show')) closeGame();
  });

  renderCards();
})();
