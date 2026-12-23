/* Read-only vocabulary practice. No database writes or persistent state. */
(function (root) {
  'use strict';
  const MODES = [
    { value: 'all', label: '전체' },
    { value: '-1', label: '미암기' },
    { value: '0', label: '미분류' },
    { value: '1', label: '암기 완료' },
  ];
  function normalize(value) {
    return String(value ?? '')
      .normalize('NFKC')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }
  function eligible(rows) {
    return rows.filter((row) => normalize(row.word) && normalize(row.meaning));
  }
  function select(rows, mode = 'all') {
    const valid = eligible(rows);
    return mode === 'all' ? valid : valid.filter((row) => String(row.familiar) === mode);
  }
  function counts(rows) {
    return Object.fromEntries(MODES.map((mode) => [mode.value, select(rows, mode.value).length]));
  }
  function shuffled(rows, rng = Math.random) {
    const result = rows.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }
  class Session {
    constructor(rows, mode = 'all', rng = Math.random, contextRows = rows) {
      // Count by English spelling across the selected book, before familiarity filtering.
      const occurrences = new Map();
      for (const row of eligible(contextRows)) {
        const word = normalize(row.word);
        occurrences.set(word, (occurrences.get(word) || 0) + 1);
      }
      this.questions = shuffled(
        select(rows, mode).map((row) => {
          const word = normalize(row.word);
          const hint =
            occurrences.get(word) > 1 ? (word.match(/[a-z]/g) || []).slice(0, 2).join('') : '';
          return { ...row, hint };
        }),
        rng
      );
      this.index = 0;
      this.results = [];
    }
    get current() {
      return this.questions[this.index] ?? null;
    }
    get answered() {
      return this.results.length > this.index;
    }
    get done() {
      return this.index >= this.questions.length;
    }
    answer(value, skip = false) {
      if (!this.current || this.answered) return null;
      const input = String(value ?? '').trim();
      if (!skip && !input) return null;
      const result = {
        question: this.current,
        input,
        correct: !skip && normalize(input) === normalize(this.current.word),
        skipped: skip,
      };
      this.results.push(result);
      return result;
    }
    next() {
      if (!this.answered || this.done) return false;
      this.index++;
      return true;
    }
    get correctCount() {
      return this.results.filter((r) => r.correct).length;
    }
    get wrong() {
      return this.results.filter((r) => !r.correct);
    }
  }
  const api = { MODES, normalize, select, counts, Session };
  root.VocatExam = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
