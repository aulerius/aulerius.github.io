/* Voter page logic. */
(function () {
  'use strict';

  var NAME_KEY = 'tournament.name';

  var el = {};
  var state = {
    tournament: null,
    ballots: [],
    bracket: null,
    sched: null,
    picks: [],
    saving: false,
    error: ''
  };

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    ['tournament-title', 'tournament-description', 'round-name', 'round-timer', 'round-count',
      'fatal', 'voter-name', 'name-hint', 'matchups', 'voting-heading', 'voting-hint', 'picks-status',
      'submit-vote', 'vote-status', 'voters-panel', 'voters-list', 'bracket', 'bracket-note',
      'bracket-panel', 'bracket-timer'
    ].forEach(function (id) { el[id] = document.getElementById(id); });

    var problem = T.configProblem();
    if (problem) return fatal(problem);

    var storedName = readStoredName();
    if (storedName) {
      el['voter-name'].value = storedName;
      lockName();
    }

    try {
      var loaded = await Promise.all([T.loadTournament(), T.loadBallots()]);
      state.tournament = loaded[0];
      state.ballots = loaded[1];
    } catch (err) {
      return fatal('Could not load the tournament. ' + T.errorMessage(err, ''));
    }

    render();

    el['voter-name'].addEventListener('input', onNameInput);
    el['submit-vote'].addEventListener('click', onSubmit);

    setInterval(tick, 1000);
    setInterval(refreshBallots, 30000);
  }

  function fatal(message) {
    el.fatal.textContent = message;
    el.fatal.classList.remove('hidden');
  }

  // ---------- name lock ----------

  function readStoredName() {
    try {
      var raw = localStorage.getItem(NAME_KEY) || '';
      return T.nameKey(raw) ? T.cleanName(raw) : '';
    } catch (err) {
      return '';
    }
  }

  function storeName(name) {
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch (err) {
      // Storage unavailable: the name still works for this page view.
    }
  }

  function lockName() {
    el['voter-name'].disabled = true;
    el['name-hint'].textContent = 'Name locked on this device. You can change your picks until the round closes.';
  }

  // ---------- derived state ----------

  function activeMatches() {
    if (!state.bracket || !state.sched) return [];
    return state.bracket.tree[state.sched.active] || [];
  }

  // A real head-to-head matchup. Byes and empty slots have no vote to cast.
  function isVotable(match) {
    return !!(match && match.a && match.b);
  }

  function currentBallot() {
    var key = T.nameKey(el['voter-name'].value);
    if (!key || !state.sched) return null;
    for (var i = 0; i < state.ballots.length; i++) {
      var b = state.ballots[i];
      if (b.round === state.sched.active && b.voter_key === key) return b;
    }
    return null;
  }

  function typedName() {
    return T.cleanName(el['voter-name'].value);
  }

  // ---------- rendering ----------

  function render() {
    var t = state.tournament;
    state.sched = T.schedule(t, Date.now());
    state.bracket = T.buildBracket(t.contestants, state.ballots, state.sched.active);

    el['tournament-title'].textContent = t.title || 'Tournament';
    el['tournament-description'].textContent = t.description || '';
    el['tournament-description'].classList.toggle('hidden', !t.description);

    renderRoundHeading();
    ensurePicks();
    renderMatchups();
    renderBracket();
    syncFromName();
  }

  function renderRoundHeading() {
    var s = state.sched;
    if (s.finished) {
      el['round-name'].textContent = 'Finished';
    } else {
      var matchCount = activeMatches().length;
      el['round-name'].textContent = T.roundLabel(matchCount) + ' - round ' + (s.active + 1) + ' of ' + s.rounds;
    }
    updateTimer(Date.now());
  }

  function updateTimer(now) {
    var s = state.sched;
    if (!s || s.finished) {
      el['round-timer'].textContent = '';
      el['bracket-timer'].textContent = 'Tournament finished.';
      return;
    }
    if (!s.nextStart) {
      el['round-timer'].textContent = 'ends when the admin advances it';
      el['bracket-timer'].textContent = 'This round ends when the admin advances it.';
      return;
    }
    var ms = s.nextStart.getTime() - now;
    var text = ms > 0
      ? 'next round in ' + T.formatCountdown(ms) + ' (' + T.formatDateTime(s.nextStart) + ')'
      : 'next round starting...';
    el['round-timer'].textContent = text;
    el['bracket-timer'].textContent = 'Voting ends ' + T.formatDateTime(s.nextStart) + ' - in ' + T.formatCountdown(ms) + '.';
  }

  function ensurePicks() {
    var matches = activeMatches();
    var next = new Array(matches.length).fill(null);
    for (var i = 0; i < matches.length; i++) {
      if (!isVotable(matches[i])) continue;
      var keep = state.picks[i];
      if (keep && (keep === matches[i].a || keep === matches[i].b)) next[i] = keep;
    }
    state.picks = next;
  }

  function prefillFromBallot() {
    var ballot = currentBallot();
    if (!ballot) return;
    var matches = activeMatches();
    for (var i = 0; i < matches.length; i++) {
      if (!isVotable(matches[i]) || state.picks[i]) continue;
      var pick = (ballot.picks || [])[i];
      if (pick && (pick === matches[i].a || pick === matches[i].b)) state.picks[i] = pick;
    }
  }

  function samePicks(saved, current) {
    var matches = activeMatches();
    for (var i = 0; i < matches.length; i++) {
      var a = (saved || [])[i] || null;
      var b = current[i] || null;
      if (a !== b) return false;
    }
    return true;
  }

  function renderMatchups() {
    var box = el.matchups;
    var matches = activeMatches();
    box.textContent = '';

    el['voting-heading'].textContent = state.sched.finished ? 'Voting closed' : 'Matchups';

    var hasVotable = matches.some(isVotable);

    if (!matches.length || !hasVotable) {
      var p = document.createElement('p');
      p.className = 'hint';
      p.textContent = state.sched.finished
        ? 'All rounds are done. Scroll down for the bracket.'
        : (!matches.length
          ? 'No matchups yet. The admin still has to set the tournament up.'
          : 'Nothing to vote on in this round. Check the bracket below.');
      box.appendChild(p);
      return;
    }

    matches.forEach(function (match, index) {
      if (!isVotable(match)) return;

      var row = document.createElement('div');
      row.className = 'match';

      var label = document.createElement('div');
      label.className = 'match-label';
      label.textContent = T.matchName(matches.length, index);
      row.appendChild(label);

      var options = document.createElement('div');
      options.className = 'match-options';

      options.appendChild(optionButton(match, index, match.a, match.aPlaceholder, 'a'));

      var vs = document.createElement('div');
      vs.className = 'vs';
      vs.textContent = 'VS';
      options.appendChild(vs);

      options.appendChild(optionButton(match, index, match.b, match.bPlaceholder, 'b'));

      row.appendChild(options);
      box.appendChild(row);
    });
  }

  function optionButton(match, index, name, placeholder, side) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'opt' + (name ? '' : ' tbd');
    btn.dataset.match = String(index);
    btn.dataset.side = side;
    btn.textContent = name || placeholder;

    btn.addEventListener('click', function () {
      if (btn.disabled || !name) return;
      state.error = '';
      state.picks[index] = name;
      applyOptionStates();
      renderBracket();
      updateStatus();
    });

    return btn;
  }

  function applyOptionStates() {
    var matches = activeMatches();
    var canType = !!T.nameKey(el['voter-name'].value);
    var enabled = canType && !state.sched.finished;

    el.matchups.querySelectorAll('.opt').forEach(function (btn) {
      var index = parseInt(btn.dataset.match, 10);
      var match = matches[index];
      if (!match) return;
      var name = btn.dataset.side === 'a' ? match.a : match.b;
      var picked = !!name && state.picks[index] === name;

      btn.disabled = !(enabled && match.a && match.b);
      btn.classList.toggle('picked', picked);
      btn.classList.toggle('dimmed', !picked && !!state.picks[index] && !!(match.a && match.b));
    });
  }

  function renderBracket() {
    var box = el.bracket;
    var s = state.sched;
    box.textContent = '';

    state.bracket.tree.forEach(function (row, round) {
      var col = document.createElement('div');
      col.className = 'bracket-round' +
        (round === s.active && !s.finished ? ' current' : '') +
        (round < s.active || s.finished ? ' done' : '') +
        (round > s.active && !s.finished ? ' future' : '');

      var head = document.createElement('h3');
      head.textContent = T.roundLabel(row.length);
      col.appendChild(head);

      row.forEach(function (match, index) {
        var showScores = round < s.active && !!match.a && !!match.b;
        col.appendChild(bracketMatch(match, T.matchLabel(row.length, index), showScores));
      });

      box.appendChild(col);
    });

    var champCol = document.createElement('div');
    champCol.className = 'bracket-round champion' + (s.finished ? ' current' : '');
    var champHead = document.createElement('h3');
    champHead.textContent = 'Winner';
    champCol.appendChild(champHead);
    var champBox = document.createElement('div');
    champBox.className = 'bracket-slot champ' + (state.bracket.champion ? ' win' : ' tbd');
    champBox.textContent = state.bracket.champion || 'TBD';
    champCol.appendChild(champBox);
    box.appendChild(champCol);

    el['bracket-note'].textContent = s.finished
      ? 'Tournament finished. Vote counts from every round are shown.'
      : 'Bold = winner. Your pick in the live round has a blue bar. Vote counts appear after a round closes.';
  }

  function bracketMatch(match, label, showScores) {
    var box = document.createElement('div');
    box.className = 'bracket-match';

    var head = document.createElement('div');
    head.className = 'bracket-match-label';
    head.textContent = label;
    box.appendChild(head);

    [['a', match.a, match.aPlaceholder, match.votesA], ['b', match.b, match.bPlaceholder, match.votesB]].forEach(function (side) {
      var name = side[1];
      var slot = document.createElement('div');
      slot.className = 'bracket-slot';

      if (!name) {
        slot.classList.add('tbd');
        slot.textContent = side[2];
      } else {
        var nameSpan = document.createElement('span');
        nameSpan.className = 'bracket-name';
        nameSpan.textContent = name;
        slot.appendChild(nameSpan);

        if (showScores) {
          var score = document.createElement('span');
          score.className = 'bracket-score';
          score.textContent = String(side[3]);
          slot.appendChild(score);
        }

        if (match.decided && match.winner === name) slot.classList.add('win');
        if (match.decided && match.winner && match.winner !== name) slot.classList.add('lose');
        if (!match.decided && state.picks[match.index] === name) slot.classList.add('mine');
      }
      box.appendChild(slot);
    });

    return box;
  }

  // ---------- status / submit ----------

  function updateStatus() {
    var matches = activeMatches();
    var votable = matches.filter(isVotable);
    var name = typedName();
    var ballot = currentBallot();
    var complete = votable.length > 0 && matches.every(function (m, i) {
      return !isVotable(m) || !!state.picks[i];
    });
    var dirty = !ballot || !samePicks(ballot.picks, state.picks);

    var btn = el['submit-vote'];
    btn.disabled = !name || !complete || !dirty || state.sched.finished || state.saving;
    btn.textContent = state.saving ? 'Saving...' : (ballot ? 'Update my vote' : 'Confirm vote');

    var picked = matches.reduce(function (count, m, i) {
      return count + (isVotable(m) && (state.picks[i] === m.a || state.picks[i] === m.b) ? 1 : 0);
    }, 0);
    el['picks-status'].textContent = votable.length ? picked + ' of ' + votable.length + ' picked' : '';

    var roundBallots = state.ballots.filter(function (b) { return b.round === state.sched.active; }).length;
    el['round-count'].textContent = roundBallots
      ? roundBallots + ' vote' + (roundBallots === 1 ? '' : 's') + ' so far'
      : '';

    if (state.sched.finished) {
      notice('Voting is closed. ' + (state.bracket.champion ? 'Winner: ' + state.bracket.champion + '.' : ''), 'ok');
      el['voting-hint'].textContent = '';
    } else if (!matches.length) {
      el['voting-hint'].textContent = 'Nothing to vote on yet.';
      hideNotice();
    } else if (!votable.length) {
      el['voting-hint'].textContent = 'Waiting for earlier results before this round can be voted on.';
      hideNotice();
    } else if (!name) {
      el['voting-hint'].textContent = 'Enter your name above to start voting.';
      hideNotice();
    } else {
      el['voting-hint'].textContent = 'Pick one in each matchup, then confirm.';
      if (ballot && !dirty) {
        notice('Your vote is in, ' + ballot.voter + '. Change a pick to update it.', 'ok');
      } else if (ballot) {
        notice('Picks changed - press "Update my vote" to save.', 'warn');
      } else {
        hideNotice();
      }
    }

    if (state.error) notice(state.error, 'bad');

    renderVoters();
  }

  function notice(message, kind) {
    el['vote-status'].textContent = message;
    el['vote-status'].className = 'notice' + (kind ? ' notice-' + kind : '');
  }

  function hideNotice() {
    el['vote-status'].className = 'notice hidden';
    el['vote-status'].textContent = '';
  }

  function renderVoters() {
    var round = state.sched.active;
    var names = state.ballots
      .filter(function (b) { return b.round === round; })
      .map(function (b) { return b.voter; });

    if (!currentBallot()) {
      el['voters-panel'].classList.add('hidden');
      return;
    }
    el['voters-panel'].classList.remove('hidden');
    el['voters-list'].textContent = names.length
      ? names.join(', ') + ' (' + names.length + ')'
      : 'Nobody yet.';
  }

  function syncFromName() {
    prefillFromBallot();
    applyOptionStates();
    updateStatus();
  }

  function onNameInput() {
    state.error = '';
    syncFromName();
  }

  async function onSubmit() {
    var name = typedName();
    if (!name) return;

    state.saving = true;
    state.error = '';
    updateStatus();

    try {
      var picks = state.picks.slice(0, activeMatches().length);
      await T.saveBallot(state.sched.active, name, picks);
      storeName(name);
      el['voter-name'].value = name;
      lockName();
      state.ballots = await T.loadBallots();
      applyOptionStates();
      updateStatus();
      el['bracket-panel'].scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      state.error = 'Could not save your vote. ' + T.errorMessage(err, '');
    } finally {
      state.saving = false;
      updateStatus();
    }
  }

  // ---------- live updates ----------

  function tick() {
    if (!state.tournament || !state.sched) return;
    var next = T.schedule(state.tournament, Date.now());
    if (next.active !== state.sched.active) {
      render();
      return;
    }
    state.sched = next;
    updateTimer(Date.now());
  }

  async function refreshBallots() {
    if (!state.tournament) return;
    try {
      state.ballots = await T.loadBallots();
      state.bracket = T.buildBracket(state.tournament.contestants, state.ballots, state.sched.active);
      renderBracket();
      updateStatus();
    } catch (err) {
      // quiet: a failed background refresh should not disturb the voter
    }
  }
})();
