// ==UserScript==
// @name         Canvas Quiz: All Questions on One Page
// @namespace    https://github.com/jacksonjhorwath-code/Canvas-Quiz
// @version      1.1.1
// @description  Shows every question of a Canvas (Classic Quizzes) quiz on one page, with a jump bar, flags and autosave. On locked quizzes, shows earlier questions read-only.
// @author       Jackson Horwath
// @match        https://canvas.umn.edu/courses/*/quizzes/*
// @match        https://*.instructure.com/courses/*/quizzes/*
// @grant        none
// @run-at       document-end
// @updateURL    https://raw.githubusercontent.com/jacksonjhorwath-code/Canvas-Quiz/main/canvas-quiz-one-page.user.js
// @downloadURL  https://raw.githubusercontent.com/jacksonjhorwath-code/Canvas-Quiz/main/canvas-quiz-one-page.user.js
// ==/UserScript==

/*
 * How it works, in short:
 * - Canvas has an official API that a student can use to read the questions
 *   of a quiz they're taking and to save answers to it. This script uses that
 *   API to draw every question on one page, and saves each answer as you go.
 * - On quizzes that lock each question after you answer it ("Lock questions
 *   after answering"), you still can't change earlier answers. Canvas won't
 *   send locked questions back, so the script keeps a read-only copy of each
 *   question as you see it (in this browser only) and shows those copies
 *   above the current question. The copies are deleted once the quiz is
 *   submitted, or after 7 days.
 * - Only Classic Quizzes are supported. New Quizzes run inside a separate
 *   app, so this script never loads there.
 */

(function () {
  'use strict';

  const path = location.pathname.match(/\/courses\/(\d+)\/quizzes\/(\d+)(\/[^?#]*)?$/);
  if (!path) return;
  const courseId = path[1];
  const quizId = path[2];
  const rest = path[3] || '';
  const isTakePage = /^\/take(\/|$)/.test(rest);
  // The quiz's main page and its results/history page are where Canvas lands after a submit.
  const isQuizPage = rest === '' || rest === '/' || /^\/history\/?$/.test(rest);
  const PREF_KEY = `cq1p:pref:${location.host}:${courseId}:${quizId}`;
  const SEEN_KEY = `cq1p:seen:${location.host}:${courseId}:${quizId}`;
  const SEEN_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

  // ---------- small helpers ----------

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    remove(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
    keys() { try { return Object.keys(localStorage); } catch (e) { return []; } },
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of [].concat(children || [])) {
      if (c == null) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function csrfToken() {
    const part = document.cookie.split('; ').find((s) => s.startsWith('_csrf_token='));
    return part ? decodeURIComponent(part.slice('_csrf_token='.length)) : '';
  }

  async function api(url, opts) {
    const method = (opts && opts.method) || 'GET';
    const body = opts && opts.body;
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken(),
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const raw = (await res.text()).replace(/^while\(1\);/, '');
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (e) { /* not JSON */ }
    if (!res.ok) {
      let msg = res.statusText;
      if (data && data.message) msg = data.message;
      else if (data && data.errors) msg = JSON.stringify(data.errors);
      throw new Error(`${res.status} ${msg}`);
    }
    return data;
  }

  // ---------- styles ----------

  const CSS = `
  .cq1p-bar{position:sticky;top:0;z-index:50;background:#fff;border:1px solid #c7cdd1;border-radius:8px;
    padding:10px 12px;margin:0 0 16px;box-shadow:0 2px 6px rgba(0,0,0,.06);font-size:14px}
  .cq1p-bar-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
  .cq1p-title{font-weight:700;margin-right:auto}
  .cq1p-msg{color:#555}
  .cq1p-msg.cq1p-err{color:#b00020}
  .cq1p-btn{border:1px solid #c7cdd1;background:#f5f5f5;border-radius:6px;padding:5px 10px;cursor:pointer;font-size:13px}
  .cq1p-btn:hover{background:#ebebeb}
  .cq1p-btn-primary{background:#0374b5;border-color:#0374b5;color:#fff}
  .cq1p-btn-primary:hover{background:#02639a}
  .cq1p-pills{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
  .cq1p-pill{min-width:30px;height:28px;border-radius:14px;border:1px solid #c7cdd1;background:#fff;cursor:pointer;
    font-size:12px;font-weight:600;padding:0 8px;position:relative}
  .cq1p-pill.cq1p-answered{background:#e6f2ea;border-color:#0b874b;color:#0b6b3c}
  .cq1p-pill.cq1p-flagged::after{content:"";position:absolute;top:-3px;right:-3px;width:9px;height:9px;border-radius:50%;background:#e66a00}
  .cq1p-pill.cq1p-error{background:#fde8ea;border-color:#b00020;color:#b00020}
  .cq1p-pill.cq1p-info{opacity:.5}
  .cq1p-pill.cq1p-external{border-style:dashed}
  .cq1p-card{border:1px solid #c7cdd1;border-radius:8px;margin:0 0 16px;background:#fff;scroll-margin-top:110px}
  .cq1p-card-head{display:flex;align-items:center;gap:10px;padding:8px 12px;background:#f5f5f5;border-bottom:1px solid #c7cdd1;
    border-radius:8px 8px 0 0;font-size:14px}
  .cq1p-card-head b{margin-right:auto}
  .cq1p-status{font-size:12px;color:#666}
  .cq1p-status.cq1p-err{color:#b00020}
  .cq1p-flag{border:none;background:none;cursor:pointer;font-size:13px;color:#666;padding:2px 4px}
  .cq1p-flag.cq1p-on{color:#e66a00;font-weight:700}
  .cq1p-body{padding:12px 14px}
  .cq1p-text{margin-bottom:12px;line-height:1.5}
  .cq1p-choice{display:flex;gap:8px;align-items:flex-start;padding:7px 8px;border-radius:6px;cursor:pointer}
  .cq1p-choice:hover{background:#f2f7fb}
  .cq1p-choice input{margin-top:3px}
  .cq1p-choice > div > p:first-child{margin-top:0}.cq1p-choice > div > p:last-child{margin-bottom:0}
  .cq1p-input{border:1px solid #c7cdd1;border-radius:4px;padding:5px 8px;font-size:14px}
  .cq1p-inline{display:inline-block;margin:0 3px;vertical-align:baseline}
  .cq1p-essay{width:100%;min-height:160px;box-sizing:border-box;border:1px solid #c7cdd1;border-radius:4px;padding:8px;font:inherit}
  .cq1p-note{font-size:12px;color:#666;margin-top:6px}
  .cq1p-match{border-collapse:collapse;width:100%}
  .cq1p-match td{padding:6px 4px;border-bottom:1px solid #eee;vertical-align:middle}
  .cq1p-extra-blanks{margin-top:8px;display:grid;gap:6px}
  .cq1p-hidden{display:none !important}
  .cq1p-earlier{border:1px solid #c7cdd1;border-radius:8px;margin:0 0 16px;background:#fafafa}
  .cq1p-earlier > summary{cursor:pointer;padding:10px 12px;font-weight:700;font-size:14px}
  .cq1p-earlier-list{padding:0 12px 4px}
  .cq1p-readonly{background:#fff;opacity:.92}
  .cq1p-readonly .cq1p-body *{cursor:default}
  .cq1p-readonly input,.cq1p-readonly select,.cq1p-readonly textarea{pointer-events:none}
  .cq1p-readonly .cq1p-body .header{display:none}
  .cq1p-picked{background:#e6f2ea;border-radius:4px;font-weight:600;box-shadow:inset 3px 0 0 #0b874b}
  .cq1p-essay-copy{border:1px solid #e0e0e0;border-radius:4px;padding:8px;background:#fcfcfc}
  `;

  // ---------- question renderers ----------
  // Each renderer returns { node, getAnswer(), isAnswered(), saveDelay }.

  function choiceLabel(a) {
    return a.html && String(a.html).trim() ? a.html : esc(a.text != null ? a.text : a.left || '');
  }

  function renderSingleChoice(q, onChange) {
    const name = `cq1p-q${q.id}`;
    const current = q.answer != null ? String(q.answer) : null;
    const box = el('div');
    q.answers.forEach((a) => {
      const input = el('input', { type: 'radio', name, value: String(a.id), onchange: onChange });
      if (current === String(a.id)) input.checked = true;
      box.appendChild(el('label', { class: 'cq1p-choice' }, [input, el('div', { html: choiceLabel(a) })]));
    });
    const checked = () => box.querySelector('input:checked');
    return {
      node: box,
      saveDelay: 0,
      getAnswer: () => (checked() ? Number(checked().value) : null),
      isAnswered: () => !!checked(),
    };
  }

  function currentMultiIds(answer) {
    if (Array.isArray(answer)) return answer.map(String);
    if (answer && typeof answer === 'object') {
      // Some Canvas versions send {"answer_123": "1", ...}
      return Object.entries(answer)
        .filter(([, v]) => String(v) === '1' || v === true)
        .map(([k]) => k.replace(/^answer_/, ''));
    }
    return [];
  }

  function renderMultiChoice(q, onChange) {
    const current = currentMultiIds(q.answer);
    const box = el('div');
    q.answers.forEach((a) => {
      const input = el('input', { type: 'checkbox', value: String(a.id), onchange: onChange });
      if (current.includes(String(a.id))) input.checked = true;
      box.appendChild(el('label', { class: 'cq1p-choice' }, [input, el('div', { html: choiceLabel(a) })]));
    });
    const ids = () => [...box.querySelectorAll('input:checked')].map((i) => Number(i.value));
    return { node: box, saveDelay: 0, getAnswer: ids, isAnswered: () => ids().length > 0 };
  }

  function renderTextAnswer(q, onChange, numeric) {
    const input = el('input', {
      type: 'text',
      class: 'cq1p-input',
      size: numeric ? 16 : 40,
      inputmode: numeric ? 'decimal' : null,
      'aria-label': 'Your answer',
      oninput: onChange,
    });
    if (q.answer != null) input.value = String(q.answer);
    const box = el('div', null, [input]);
    return {
      node: box,
      saveDelay: 800,
      getAnswer: () => {
        const v = input.value.trim();
        if (numeric) return v === '' ? null : v;
        return input.value;
      },
      isAnswered: () => input.value.trim() !== '',
    };
  }

  // Canvas stores essays as HTML. This view edits them as plain text.
  function htmlToText(html) {
    const d = document.createElement('div');
    d.innerHTML = String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n');
    return (d.textContent || '').replace(/\u00a0/g, ' ').trim();
  }

  function textToHtml(text) {
    const t = String(text || '').trim();
    if (!t) return '';
    return t.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  }

  function renderEssay(q, onChange) {
    const ta = el('textarea', { class: 'cq1p-essay', 'aria-label': 'Your answer', oninput: onChange });
    ta.value = htmlToText(q.answer);
    const box = el('div', null, [
      ta,
      el('div', { class: 'cq1p-note', text: 'Plain text box. For bold, lists or images, use “Back to Canvas view”.' }),
    ]);
    return {
      node: box,
      saveDelay: 1200,
      getAnswer: () => textToHtml(ta.value),
      isAnswered: () => ta.value.trim() !== '',
    };
  }

  function blankIdsFor(q) {
    const ids = [];
    q.answers.forEach((a) => { if (a.blank_id != null && !ids.includes(String(a.blank_id))) ids.push(String(a.blank_id)); });
    if (!ids.length) {
      const re = /\[([^\[\]<>]+)\]/g;
      let m;
      while ((m = re.exec(q.text))) if (!ids.includes(m[1])) ids.push(m[1]);
    }
    return ids;
  }

  // Puts an input/select into the question text wherever [blank] appears.
  // Blanks that aren't in the text get listed underneath instead.
  function placeBlanks(textNode, blanks, makeControl) {
    let html = textNode.innerHTML;
    const placed = new Set();
    blanks.forEach((b, i) => {
      const token = `[${b}]`;
      const variants = [token, esc(token)];
      for (const v of variants) {
        if (html.includes(v)) {
          html = html.split(v).join(`<span data-cq1p-blank="${i}"></span>`);
          placed.add(b);
          break;
        }
      }
    });
    textNode.innerHTML = html;
    const controls = {};
    blanks.forEach((b, i) => {
      controls[b] = [];
      textNode.querySelectorAll(`span[data-cq1p-blank="${i}"]`).forEach((span) => {
        const c = makeControl(b);
        c.classList.add('cq1p-inline');
        span.replaceWith(c);
        controls[b].push(c);
      });
    });
    const extra = el('div', { class: 'cq1p-extra-blanks' });
    blanks.filter((b) => !placed.has(b)).forEach((b) => {
      const c = makeControl(b);
      controls[b].push(c);
      extra.appendChild(el('label', null, [el('span', { text: `${b}: ` }), c]));
    });
    // If the same blank appears more than once, keep the copies in sync.
    Object.values(controls).forEach((list) => {
      if (list.length < 2) return;
      list.forEach((c) => c.addEventListener('input', () => list.forEach((o) => { if (o !== c) o.value = c.value; })));
    });
    return { controls, extra: extra.children.length ? extra : null };
  }

  function renderFillBlanks(q, onChange, textNode) {
    const blanks = blankIdsFor(q);
    const current = (q.answer && typeof q.answer === 'object') ? q.answer : {};
    const { controls, extra } = placeBlanks(textNode, blanks, (b) => {
      const i = el('input', { type: 'text', class: 'cq1p-input', size: 14, 'aria-label': `Blank ${b}`, oninput: onChange });
      if (current[b] != null) i.value = String(current[b]);
      return i;
    });
    const value = (b) => (controls[b][0] ? controls[b][0].value : '');
    return {
      node: extra || el('div'),
      saveDelay: 800,
      getAnswer: () => {
        const out = {};
        blanks.forEach((b) => { out[b] = value(b); });
        return out;
      },
      isAnswered: () => blanks.some((b) => value(b).trim() !== ''),
    };
  }

  function renderDropdowns(q, onChange, textNode) {
    const blanks = blankIdsFor(q);
    const current = (q.answer && typeof q.answer === 'object') ? q.answer : {};
    const { controls, extra } = placeBlanks(textNode, blanks, (b) => {
      const s = el('select', { class: 'cq1p-input', 'aria-label': `Blank ${b}`, onchange: onChange });
      s.appendChild(el('option', { value: '', text: '[ Select ]' }));
      q.answers.filter((a) => String(a.blank_id) === b).forEach((a) => {
        s.appendChild(el('option', { value: String(a.id), text: htmlToText(a.text != null ? a.text : a.html) }));
      });
      if (current[b] != null) s.value = String(current[b]);
      s.addEventListener('change', () => controls[b].forEach((o) => { o.value = s.value; }));
      return s;
    });
    const value = (b) => (controls[b][0] ? controls[b][0].value : '');
    return {
      node: extra || el('div'),
      saveDelay: 0,
      getAnswer: () => {
        const out = {};
        blanks.forEach((b) => { if (value(b)) out[b] = Number(value(b)); });
        return out;
      },
      isAnswered: () => blanks.some((b) => value(b) !== ''),
    };
  }

  function renderMatching(q, onChange) {
    const current = {};
    (Array.isArray(q.answer) ? q.answer : []).forEach((p) => {
      if (p && p.answer_id != null) current[String(p.answer_id)] = p.match_id != null ? String(p.match_id) : '';
    });
    const table = el('table', { class: 'cq1p-match' });
    const selects = [];
    q.answers.forEach((a) => {
      const s = el('select', { class: 'cq1p-input', 'data-answer-id': String(a.id), onchange: onChange });
      s.appendChild(el('option', { value: '', text: '[ Choose ]' }));
      q.matches.forEach((m) => s.appendChild(el('option', { value: String(m.match_id), text: htmlToText(m.text) })));
      if (current[String(a.id)]) s.value = current[String(a.id)];
      selects.push(s);
      table.appendChild(el('tr', null, [
        el('td', { html: a.left_html || esc(a.left != null ? a.left : a.text) }),
        el('td', null, [s]),
      ]));
    });
    return {
      node: table,
      saveDelay: 0,
      getAnswer: () => selects.filter((s) => s.value).map((s) => ({
        answer_id: Number(s.getAttribute('data-answer-id')),
        match_id: Number(s.value),
      })),
      isAnswered: () => selects.some((s) => s.value),
    };
  }

  // ---------- main view ----------

  function questionOrderFromSidebar() {
    const ids = [];
    document.querySelectorAll('a[href*="/take/questions/"]').forEach((a) => {
      const m = a.getAttribute('href').match(/\/take\/questions\/(\d+)/);
      if (m && !ids.includes(m[1])) ids.push(m[1]);
    });
    return ids;
  }

  function normalize(sq) {
    const q = sq.quiz_question || sq;
    return {
      id: sq.id,
      flagged: !!sq.flagged,
      answer: sq.answer,
      type: q.question_type || '',
      name: q.question_name || '',
      text: q.question_text || '',
      points: q.points_possible,
      answers: q.answers || sq.answers || [],
      matches: q.matches || [],
    };
  }

  function startView(ctx) {
    const { form, bar, sub } = ctx;
    const questions = ctx.questions;
    const list = el('div', { class: 'cq1p-list' });
    const pills = el('div', { class: 'cq1p-pills' });
    const msg = bar.querySelector('.cq1p-msg');
    let number = 0;

    const setMsg = (t, isErr) => { msg.textContent = t; msg.classList.toggle('cq1p-err', !!isErr); };

    function refreshSummary() {
      const real = questions.filter((q) => q.counts && q.ui);
      const done = real.filter((q) => q.ui && q.ui.isAnswered()).length;
      const saving = questions.some((q) => q.saving || q.timer);
      const errors = questions.filter((q) => q.error).length;
      if (errors) setMsg(`${done}/${real.length} answered · ${errors} not saved — check the red questions`, true);
      else setMsg(`${done}/${real.length} answered · ${saving ? 'saving…' : 'all saved'}`, false);
      questions.forEach((q) => {
        if (!q.pill || !q.counts) return;
        q.pill.classList.toggle('cq1p-answered', !!(q.ui && q.ui.isAnswered()));
        q.pill.classList.toggle('cq1p-external', !q.ui);
        q.pill.classList.toggle('cq1p-flagged', q.flagged);
        q.pill.classList.toggle('cq1p-error', !!q.error);
      });
    }

    function setStatus(q, text, isErr) {
      q.statusEl.textContent = text;
      q.statusEl.classList.toggle('cq1p-err', !!isErr);
    }

    function save(q) {
      clearTimeout(q.timer);
      q.timer = null;
      q.saving = true;
      setStatus(q, 'Saving…');
      refreshSummary();
      q.chain = (q.chain || Promise.resolve()).then(async () => {
        try {
          await api(`/api/v1/quiz_submissions/${sub.id}/questions`, {
            method: 'POST',
            body: {
              attempt: sub.attempt,
              validation_token: sub.token,
              quiz_questions: [{ id: q.id, answer: q.ui.getAnswer() }],
            },
          });
          q.error = null;
          setStatus(q, 'Saved');
        } catch (e) {
          q.error = e.message;
          setStatus(q, `Not saved (${e.message}) — change the answer to retry`, true);
        } finally {
          q.saving = false;
          refreshSummary();
        }
      });
      return q.chain;
    }

    function changed(q) {
      clearTimeout(q.timer);
      const delay = q.ui.saveDelay || 0;
      if (delay) {
        q.timer = setTimeout(() => save(q), delay);
        setStatus(q, 'Typing…');
        refreshSummary();
      } else {
        save(q);
      }
    }

    async function flushAll() {
      const jobs = [];
      questions.forEach((q) => { if (q.timer) jobs.push(save(q)); });
      questions.forEach((q) => { if (q.chain) jobs.push(q.chain); });
      await Promise.all(jobs);
    }

    async function toggleFlag(q) {
      const action = q.flagged ? 'unflag' : 'flag';
      try {
        await api(`/api/v1/quiz_submissions/${sub.id}/questions/${q.id}/${action}`, {
          method: 'PUT',
          body: { attempt: sub.attempt, validation_token: sub.token },
        });
        q.flagged = !q.flagged;
        q.flagBtn.classList.toggle('cq1p-on', q.flagged);
        q.flagBtn.textContent = q.flagged ? '⚑ Flagged' : '⚐ Flag';
      } catch (e) {
        setStatus(q, `Couldn't flag (${e.message})`, true);
      }
      refreshSummary();
    }

    questions.forEach((q) => {
      const isInfo = q.type === 'text_only_question';
      q.counts = !isInfo;
      if (!isInfo) number += 1;
      const label = isInfo ? 'Info' : `Question ${number}`;

      const textNode = el('div', { class: 'cq1p-text user_content', html: q.text });
      q.statusEl = el('span', { class: 'cq1p-status' });
      q.flagBtn = el('button', {
        type: 'button',
        class: `cq1p-flag${q.flagged ? ' cq1p-on' : ''}`,
        text: q.flagged ? '⚑ Flagged' : '⚐ Flag',
        onclick: () => toggleFlag(q),
      });
      const pts = q.points != null && !isInfo ? `${q.points} pt${Number(q.points) === 1 ? '' : 's'}` : '';
      const head = el('div', { class: 'cq1p-card-head' }, [
        el('b', { text: label }),
        q.statusEl,
        pts ? el('span', { class: 'cq1p-status', text: pts }) : null,
        isInfo ? null : q.flagBtn,
      ]);
      const body = el('div', { class: 'cq1p-body' }, [textNode]);
      const onChange = () => changed(q);

      switch (q.type) {
        case 'multiple_choice_question':
        case 'true_false_question':
          q.ui = renderSingleChoice(q, onChange); break;
        case 'multiple_answers_question':
          q.ui = renderMultiChoice(q, onChange); break;
        case 'short_answer_question':
          q.ui = renderTextAnswer(q, onChange, false); break;
        case 'numerical_question':
        case 'calculated_question':
          q.ui = renderTextAnswer(q, onChange, true); break;
        case 'essay_question':
          q.ui = renderEssay(q, onChange); break;
        case 'fill_in_multiple_blanks_question':
          q.ui = renderFillBlanks(q, onChange, textNode); break;
        case 'multiple_dropdowns_question':
          q.ui = renderDropdowns(q, onChange, textNode); break;
        case 'matching_question':
          q.ui = renderMatching(q, onChange); break;
        case 'text_only_question':
          q.ui = null; break;
        default: {
          // File uploads and anything unknown: send them to Canvas's own page.
          q.ui = null;
          body.appendChild(el('div', { class: 'cq1p-note' }, [
            'This question type only works in Canvas’s own view. ',
            el('a', {
              href: `/courses/${courseId}/quizzes/${quizId}/take/questions/${q.id}`,
              onclick: () => store.set(PREF_KEY, 'off'),
              text: 'Answer it there',
            }),
            ', then switch back with the button at the top.',
          ]));
        }
      }
      if (q.ui) body.appendChild(q.ui.node);

      q.card = el('div', { class: 'cq1p-card', id: `cq1p-card-${q.id}` }, [head, body]);
      list.appendChild(q.card);

      q.pill = el('button', {
        type: 'button',
        class: `cq1p-pill${q.counts ? '' : ' cq1p-info'}`,
        text: q.counts ? String(number) : 'i',
        title: label,
        onclick: () => q.card.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      });
      pills.appendChild(q.pill);
    });

    // Buttons in the bar.
    const submitBtn = el('button', {
      type: 'button',
      class: 'cq1p-btn cq1p-btn-primary',
      text: 'Submit quiz',
      onclick: async () => {
        submitBtn.disabled = true;
        try {
          setMsg('Saving everything before submitting…');
          await flushAll();
          const failed = questions.filter((q) => q.error);
          if (failed.length) {
            alert(`${failed.length} answer(s) didn't save. Fix the red questions before submitting.`);
            return;
          }
          const left = questions.filter((q) => q.counts && q.ui && !q.ui.isAnswered()).length;
          const note = left ? `\n\n${left} question(s) are still unanswered.` : '';
          if (!confirm(`Submit this quiz?${note}`)) { refreshSummary(); return; }
          await api(`/api/v1/courses/${courseId}/quizzes/${quizId}/submissions/${sub.id}/complete`, {
            method: 'POST',
            body: { attempt: sub.attempt, validation_token: sub.token },
          });
          leavePage(`/courses/${courseId}/quizzes/${quizId}`);
        } catch (e) {
          setMsg(`Submit failed (${e.message}). Your answers are saved; try Canvas’s view to submit.`, true);
        } finally {
          submitBtn.disabled = false;
        }
      },
    });
    const backBtn = el('button', {
      type: 'button',
      class: 'cq1p-btn',
      text: 'Back to Canvas view',
      onclick: async () => {
        await flushAll();
        const failed = questions.filter((q) => q.error).length;
        if (failed && !confirm(`${failed} answer(s) didn't save and will be lost if you switch. Switch anyway?`)) return;
        store.set(PREF_KEY, 'off');
        leavePage(location.href);
      },
    });
    const row = bar.querySelector('.cq1p-bar-row');
    row.appendChild(backBtn);
    row.appendChild(submitBtn);
    bar.appendChild(pills);

    // Swap Canvas's single question out for the full list.
    // Canvas's own question inputs are removed (not just hidden) so its
    // background autosave can't send an old answer over a newer one.
    form.querySelectorAll('.question_holder').forEach((n) => n.remove());
    form.querySelectorAll('[name^="question_"]').forEach((n) => n.remove());
    form.classList.add('cq1p-hidden');
    bar.after(list);

    window.addEventListener('beforeunload', (e) => {
      if (questions.some((q) => q.saving || q.timer)) { e.preventDefault(); e.returnValue = ''; }
    });

    refreshSummary();
  }

  // ---------- locked quizzes: read-only copies of earlier questions ----------

  function readSeen() {
    try { return JSON.parse(store.get(SEEN_KEY) || 'null'); } catch (e) { return null; }
  }

  function cleanupOldCopies() {
    const now = Date.now();
    store.keys().filter((k) => k.startsWith('cq1p:seen:')).forEach((k) => {
      let data = null;
      try { data = JSON.parse(store.get(k)); } catch (e) { /* broken entry */ }
      if (!data || !data.updated || now - data.updated > SEEN_MAX_AGE) store.remove(k);
    });
  }

  // Makes a frozen, read-only HTML copy of Canvas's question, with the
  // answer you picked or typed filled in. Nothing in it can be submitted.
  function snapshotQuestion(qEl) {
    const clone = qEl.cloneNode(true);
    const live = qEl.querySelectorAll('input, select, textarea');
    const copies = clone.querySelectorAll('input, select, textarea');
    live.forEach((src, i) => {
      const dst = copies[i];
      if (!dst) return;
      const type = (src.getAttribute('type') || '').toLowerCase();
      if (type === 'radio' || type === 'checkbox') {
        if (src.checked) {
          dst.setAttribute('checked', '');
          // Disabled radios/checkboxes are faint, so highlight the picked answer too.
          const row = dst.closest('.answer, label') || dst.parentElement;
          if (row) row.classList.add('cq1p-picked');
        } else {
          dst.removeAttribute('checked');
        }
      } else if (src.tagName === 'SELECT') {
        [...dst.options].forEach((o, j) => {
          if (src.options[j] && src.options[j].selected) o.setAttribute('selected', ''); else o.removeAttribute('selected');
        });
      } else if (src.tagName === 'TEXTAREA') {
        const editor = window.tinymce && src.id && window.tinymce.get(src.id);
        const html = editor ? editor.getContent() : textToHtml(src.value);
        dst.replaceWith(el('div', { class: 'cq1p-essay-copy user_content', html: html || '<em>(blank)</em>' }));
      } else if (type !== 'hidden') {
        dst.setAttribute('value', src.value);
      }
    });
    clone.querySelectorAll('script, iframe, button, input[type="hidden"], .mce-tinymce, .tox, .flag_question').forEach((n) => n.remove());
    [clone, ...clone.querySelectorAll('*')].forEach((n) => {
      ['name', 'id', 'for', 'form', 'aria-describedby', 'aria-labelledby'].forEach((a) => n.removeAttribute(a));
      [...n.attributes].forEach((a) => { if (/^on/i.test(a.name)) n.removeAttribute(a.name); });
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(n.tagName)) {
        n.setAttribute('disabled', '');
        n.setAttribute('tabindex', '-1');
      }
    });
    return clone.outerHTML;
  }

  function findCurrentQuestion(form) {
    const candidates = form.querySelectorAll('.question[id^="question_"], [id^="question_"]');
    for (const n of candidates) {
      const m = n.id.match(/^question_(\d+)$/);
      if (m) return { qEl: n, qid: m[1] };
    }
    return null;
  }

  function startLockedView(form, bar, attempt) {
    const msg = bar.querySelector('.cq1p-msg');
    const current = findCurrentQuestion(form);
    let data = readSeen();
    if (!data || String(data.attempt) !== String(attempt)) data = { attempt: String(attempt), items: {} };

    // Earlier questions = everything saved except the one on screen now.
    const earlier = Object.entries(data.items)
      .filter(([qid]) => !current || qid !== current.qid)
      .sort((a, b) => a[1].seq - b[1].seq);

    msg.textContent = earlier.length
      ? 'This quiz locks answered questions. Earlier questions are shown read-only below.'
      : 'This quiz locks answered questions. Earlier questions will show here read-only as you go.';

    if (earlier.length) {
      const list = el('div', { class: 'cq1p-earlier-list' });
      earlier.forEach(([, item]) => {
        list.appendChild(el('div', { class: 'cq1p-card cq1p-readonly' }, [
          el('div', { class: 'cq1p-card-head' }, [
            el('b', { text: item.label || 'Earlier question' }),
            el('span', { class: 'cq1p-status', text: 'Locked · read-only' }),
          ]),
          el('div', { class: 'cq1p-body', html: item.html }),
        ]));
      });
      // Remember whether you closed this section, so it stays closed on the next question.
      const box = el('details', { class: 'cq1p-earlier', open: !data.collapsed }, [
        el('summary', { text: `Earlier questions (${earlier.length})` }),
        list,
      ]);
      box.addEventListener('toggle', () => {
        const latest = readSeen();
        const d = latest && String(latest.attempt) === String(attempt) ? latest : data;
        d.collapsed = !box.open;
        d.updated = Date.now();
        store.set(SEEN_KEY, JSON.stringify(d));
        data = d;
      });
      bar.after(box);
    }

    if (!current) return;

    // Keep the copy of the current question up to date, so it's ready
    // to show read-only once you move on.
    const labelEl = current.qEl.querySelector('.header .name, .question_name, .name');
    const label = labelEl ? labelEl.textContent.trim() : '';
    let timer = null;
    const saveCurrent = () => {
      clearTimeout(timer);
      const latest = readSeen();
      const d = latest && String(latest.attempt) === String(attempt) ? latest : data;
      const prev = d.items[current.qid];
      const seq = prev ? prev.seq : Object.values(d.items).reduce((mx, it) => Math.max(mx, it.seq), 0) + 1;
      d.items[current.qid] = { label, seq, html: snapshotQuestion(current.qEl) };
      d.updated = Date.now();
      store.set(SEEN_KEY, JSON.stringify(d));
      data = d;
    };
    saveCurrent();
    form.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(saveCurrent, 300); });
    form.addEventListener('change', () => { clearTimeout(timer); timer = setTimeout(saveCurrent, 300); });
    form.addEventListener('submit', saveCurrent, true);
    form.addEventListener('click', (e) => { if (e.target.closest('button, input[type="submit"]')) saveCurrent(); }, true);
    window.addEventListener('pagehide', saveCurrent);
  }

  // After a submit, Canvas sends you to the quiz's main page. If the attempt
  // is finished, delete the saved copies for this quiz.
  async function cleanupAfterSubmit() {
    if (!store.get(SEEN_KEY)) return;
    try {
      const data = await api(`/api/v1/courses/${courseId}/quizzes/${quizId}/submission`);
      const s = data && data.quiz_submissions && data.quiz_submissions[0];
      if (!s || s.workflow_state !== 'untaken') store.remove(SEEN_KEY);
    } catch (e) { /* try again next visit; old copies expire after 7 days anyway */ }
  }

  function leavePage(url) {
    // Canvas warns before leaving a quiz page; skip that for our own navigation.
    window.onbeforeunload = null;
    if (window.jQuery) window.jQuery(window).off('beforeunload');
    location.href = url;
  }

  async function main() {
    cleanupOldCopies();
    if (isQuizPage) { cleanupAfterSubmit(); return; }
    if (!isTakePage) return;
    const form = document.getElementById('submit_quiz_form');
    if (!form) return; // not on a page with quiz questions (e.g. access-code screen)

    const style = el('style', { text: CSS });
    document.head.appendChild(style);

    const bar = el('div', { class: 'cq1p-bar' }, [
      el('div', { class: 'cq1p-bar-row' }, [
        el('span', { class: 'cq1p-title', text: 'One-page quiz view' }),
        el('span', { class: 'cq1p-msg', text: 'Loading…' }),
      ]),
    ]);
    form.parentNode.insertBefore(bar, form);
    const msg = bar.querySelector('.cq1p-msg');
    const fail = (t) => { msg.textContent = t; msg.classList.add('cq1p-err'); };

    let quiz;
    try {
      quiz = await api(`/api/v1/courses/${courseId}/quizzes/${quizId}`);
    } catch (e) {
      fail(`Couldn’t read this quiz’s settings (${e.message}). Canvas’s normal view is unchanged.`);
      return;
    }

    if (quiz.cant_go_back) {
      // Answers stay locked; this only shows copies of questions you've already seen.
      const attemptEl = document.querySelector('#submit_quiz_form input[name="attempt"], input[name="attempt"]');
      startLockedView(form, bar, attemptEl ? attemptEl.value : '?');
      return;
    }

    const pref = store.get(PREF_KEY);
    const on = pref ? pref === 'on' : !!quiz.one_question_at_a_time;
    if (!on) {
      msg.textContent = '';
      bar.querySelector('.cq1p-bar-row').appendChild(el('button', {
        type: 'button',
        class: 'cq1p-btn cq1p-btn-primary',
        text: 'Show all questions on one page',
        onclick: () => { store.set(PREF_KEY, 'on'); leavePage(location.href); },
      }));
      return;
    }

    try {
      const tokenEl = document.querySelector('#submit_quiz_form input[name="validation_token"], input[name="validation_token"]');
      const attemptEl = document.querySelector('#submit_quiz_form input[name="attempt"], input[name="attempt"]');
      const subData = await api(`/api/v1/courses/${courseId}/quizzes/${quizId}/submission`);
      const s = subData && subData.quiz_submissions && subData.quiz_submissions[0];
      if (!s) throw new Error('no open attempt found');
      const sub = {
        id: s.id,
        attempt: attemptEl && attemptEl.value ? Number(attemptEl.value) : s.attempt,
        token: tokenEl && tokenEl.value ? tokenEl.value : s.validation_token,
      };
      if (!sub.token) throw new Error('missing validation token');

      const qData = await api(`/api/v1/quiz_submissions/${sub.id}/questions?include[]=quiz_question`);
      let questions = ((qData && qData.quiz_submission_questions) || []).map(normalize);
      if (!questions.length) throw new Error('Canvas returned no questions');

      // Match Canvas's own numbering when the sidebar lists the questions.
      const order = questionOrderFromSidebar();
      if (order.length) {
        const rank = (q) => { const i = order.indexOf(String(q.id)); return i === -1 ? 1e9 : i; };
        questions = questions.map((q, i) => ({ q, i })).sort((a, b) => (rank(a.q) - rank(b.q)) || (a.i - b.i)).map((x) => x.q);
      }

      startView({ form, bar, sub, questions });
    } catch (e) {
      fail(`Couldn’t load the one-page view (${e.message}). Canvas’s normal view is unchanged.`);
      bar.querySelector('.cq1p-bar-row').appendChild(el('button', {
        type: 'button',
        class: 'cq1p-btn',
        text: 'Turn off for this quiz',
        onclick: () => { store.set(PREF_KEY, 'off'); bar.remove(); },
      }));
    }
  }

  main();
})();
