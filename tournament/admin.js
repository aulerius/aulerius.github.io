/* Admin page logic. */
(function () {
  'use strict';

  var el = {};
  var state = { tournament: null, ballots: [], bracket: null, sched: null };
  var timeInputs = [];

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    ['fatal', 'login-panel', 'admin-area', 'email', 'password', 'sign-in', 'login-status',
      'sign-out', 'user-email', 'admin-message', 'live-summary', 'schedule-note', 'force-next',
      'finish', 'round-set', 'apply-round', 'auto-round', 'adm-title', 'adm-description',
      'adm-contestants', 'contestant-count', 'round-times', 'save-tournament', 'save-status',
      'tally-round', 'tallies', 'ballot-count', 'ballots', 'reset-votes'
    ].forEach(function (id) { el[id] = document.getElementById(id); });

    var problem = T.configProblem();
    if (problem) return fatal(problem);

    el['sign-in'].addEventListener('click', signIn);
    el['sign-out'].addEventListener('click', signOut);
    el.password.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') signIn();
    });

    el['adm-contestants'].addEventListener('input', onContestantsInput);
    el['save-tournament'].addEventListener('click', saveTournament);
    el['force-next'].addEventListener('click', advanceRound);
    el['finish'].addEventListener('click', finishTournament);
    el['apply-round'].addEventListener('click', applyRoundNumber);
    el['auto-round'].addEventListener('click', function () {
      writeRound({ current_round: 0 }, 'Manual override cleared.');
    });
    el['reset-votes'].addEventListener('click', resetVotes);

    var session = await T.db.auth.getSession();
    if (session && session.data && session.data.session) {
      showAdmin();
    } else {
      showLogin();
    }
  }

  function fatal(message) {
    el.fatal.textContent = message;
    el.fatal.classList.remove('hidden');
  }

  function message(text, kind) {
    el['admin-message'].textContent = text;
    el['admin-message'].className = 'notice' + (kind ? ' notice-' + kind : '');
    if (/JWT|session|token/i.test(text) && /expired|invalid|required/i.test(text)) {
      setTimeout(showLogin, 1500);
    }
  }

  function showLogin() {
    el['login-panel'].classList.remove('hidden');
    el['admin-area'].classList.add('hidden');
  }

  function showAdmin() {
    el['login-panel'].classList.add('hidden');
    el['admin-area'].classList.remove('hidden');
    refresh();
  }

  // ---------- auth ----------

  async function signIn() {
    el['login-status'].textContent = 'Signing in...';
    var res = await T.db.auth.signInWithPassword({
      email: el.email.value.trim(),
      password: el.password.value
    });
    if (res.error) {
      el['login-status'].textContent = loginHint(res.error.message);
      return;
    }
    el['login-status'].textContent = '';
    el.password.value = '';
    showAdmin();
  }

  function loginHint(msg) {
    var text = msg || 'Sign in failed.';
    if (/invalid login credentials/i.test(text)) {
      return text + ' - wrong email/password, the user has no password (was it made with "Invite user"?), or it was created in a different project.';
    }
    if (/email not confirmed/i.test(text)) {
      return text + ' - confirm the user in Supabase (Users -> the user -> Confirm) or recreate it with "Auto Confirm User" ticked.';
    }
    if (/email logins are disabled/i.test(text)) {
      return text + ' - Authentication -> Providers -> Email: turn the Email provider back on ("Allow new users to sign up" is the separate toggle you want off).';
    }
    return text;
  }

  async function signOut() {
    await T.db.auth.signOut();
    location.reload();
  }

  // ---------- loading ----------

  async function refresh() {
    try {
      var loaded = await Promise.all([T.loadTournament(), T.loadBallots()]);
      state.tournament = loaded[0];
      state.ballots = loaded[1];
    } catch (err) {
      return message('Could not load data. ' + T.errorMessage(err, ''), 'bad');
    }
    fillForm();
    renderAll();
  }

  function renderAll() {
    var t = state.tournament;
    state.sched = T.schedule(t, Date.now());
    state.bracket = T.buildBracket(t.contestants, state.ballots, state.sched.active);

    var session = T.db.auth.getSession();
    if (session && session.then) {
      session.then(function (res) {
        var user = res && res.data && res.data.session && res.data.session.user;
        el['user-email'].textContent = user ? user.email : '(not signed in)';
      });
    }

    renderRoundControl();
    renderTallies();
    renderBallots();
  }

  function fillForm() {
    var t = state.tournament;
    el['adm-title'].value = t.title || '';
    el['adm-description'].value = t.description || '';
    el['adm-contestants'].value = (t.contestants || []).join('\n');
    buildRoundTimeInputs((t.round_start || []).map(T.isoToLocalInput));
    updateContestantCount();
  }

  // ---------- round control ----------

  function renderRoundControl() {
    var s = state.sched;
    var total = state.ballots.length;
    var thisRound = state.ballots.filter(function (b) { return b.round === s.active; }).length;

    if (s.finished) {
      el['live-summary'].textContent = 'Tournament is finished. Winner: ' +
        (state.bracket.champion || 'none') + '. Ballots total: ' + total + '.';
    } else {
      var label = T.roundLabel((state.bracket.tree[s.active] || []).length);
      el['live-summary'].textContent = label + ' (round ' + (s.active + 1) + ' of ' + s.rounds +
        ') is live. ' + thisRound + ' ballot' + (thisRound === 1 ? '' : 's') +
        ' this round, ' + total + ' overall.';
    }

    el['schedule-note'].textContent = s.finished
      ? ''
      : (s.nextStart
        ? 'Next round starts ' + T.formatDateTime(s.nextStart) + ' (in ' + T.formatCountdown(s.nextStart.getTime() - Date.now()) + ').'
        : 'No start time set for the next round - it waits for you.');

    var isLast = !s.finished && s.active === s.rounds - 1;
    el['force-next'].disabled = s.finished;
    el['force-next'].textContent = isLast ? 'Close final round' : 'Force next round';
    el['finish'].disabled = s.finished;
    el['round-set'].max = String(s.rounds);
    if (!el['round-set'].value) el['round-set'].value = String(s.active + 1);
  }

  async function advanceRound() {
    var s = T.schedule(state.tournament, Date.now());
    if (s.finished) return message('Tournament is already finished.', 'warn');
    if (s.active >= s.rounds - 1) return writeRound({ current_round: s.rounds }, 'Final round closed.');
    return writeRound({ current_round: s.active + 1 }, 'Moved on to round ' + (s.active + 2) + '.');
  }

  async function finishTournament() {
    if (!confirm('Close the tournament and show the winner? Voting stops.')) return;
    var s = T.schedule(state.tournament, Date.now());
    return writeRound({ current_round: s.rounds }, 'Tournament finished.');
  }

  async function applyRoundNumber() {
    var s = T.schedule(state.tournament, Date.now());
    var n = parseInt(el['round-set'].value, 10);
    if (!n || n < 1 || n > s.rounds) {
      return message('Round number must be between 1 and ' + s.rounds + '.', 'warn');
    }
    return writeRound({ current_round: n - 1 }, 'Manual override: round ' + n + ' is the live round.');
  }

  async function writeRound(fields, okMessage) {
    try {
      state.tournament = await T.saveTournament(fields);
    } catch (err) {
      return message('Could not save. ' + T.errorMessage(err, ''), 'bad');
    }
    message(okMessage, 'ok');
    renderAll();
  }

  // ---------- tournament settings ----------

  function parseLines(text) {
    return String(text || '').split('\n').map(function (line) {
      return line.trim();
    }).filter(function (line) {
      return line.length > 0;
    });
  }

  function howManyContestants() {
    return parseLines(el['adm-contestants'].value).length;
  }

  function updateContestantCount() {
    var n = howManyContestants();
    if (n < 2) {
      el['contestant-count'].textContent = 'Need at least 2 contestants.';
      return;
    }
    var size = T.bracketSize(n);
    var rounds = T.totalRounds(n);
    var byes = size - n;
    el['contestant-count'].textContent = n + ' contestants - bracket of ' + size +
      ' with ' + rounds + ' round' + (rounds === 1 ? '' : 's') +
      (byes ? ' (' + byes + ' bye' + (byes === 1 ? '' : 's') + ')' : '') + '.';
  }

  function buildRoundTimeInputs(values) {
    var n = Math.max(howManyContestants(), 2);
    var rounds = T.totalRounds(n);
    var size = T.bracketSize(n);
    var carry = values || timeInputs.map(function (input) { return input.value; });

    el['round-times'].textContent = '';
    timeInputs = [];

    for (var r = 0; r < rounds; r++) {
      var label = document.createElement('span');
      label.textContent = 'Round ' + (r + 1) + ' - ' + T.roundLabel(size / Math.pow(2, r + 1));

      var input = document.createElement('input');
      input.type = 'datetime-local';
      input.className = 'text-input';
      input.value = carry[r] || '';

      var row = document.createElement('label');
      row.className = 'round-time-row';
      row.appendChild(label);
      row.appendChild(input);

      el['round-times'].appendChild(row);
      timeInputs.push(input);
    }
  }

  function onContestantsInput() {
    updateContestantCount();
    buildRoundTimeInputs();
  }

  async function saveTournament() {
    var names = parseLines(el['adm-contestants'].value);
    if (names.length < 2) return message('Enter at least 2 contestants.', 'warn');
    if (names.length > 32) return message('32 contestants is the maximum.', 'warn');

    var keys = names.map(function (n) { return n.toLowerCase(); });
    if (new Set(keys).size !== keys.length) {
      return message('Two contestants have the same name - rename one.', 'warn');
    }

    var starts = timeInputs.map(function (input) { return T.localInputToIso(input.value); });
    var changed = names.join('\n') !== (state.tournament.contestants || []).join('\n');

    if (changed && state.ballots.length > 0) {
      if (!confirm('The contestant list changed. All existing ballots will be deleted and the tournament restarts at round 1. Continue?')) {
        return;
      }
      try {
        await T.deleteAllBallots();
      } catch (err) {
        return message('Could not delete old ballots. ' + T.errorMessage(err, ''), 'bad');
      }
    }

    var fields = {
      title: el['adm-title'].value.trim() || 'Tournament',
      description: el['adm-description'].value.trim(),
      contestants: names,
      round_start: starts
    };
    if (changed) fields.current_round = 0;

    try {
      await T.saveTournament(fields);
      el['save-status'].textContent = 'Saved.';
    } catch (err) {
      return message('Could not save. ' + T.errorMessage(err, ''), 'bad');
    }
    message('Tournament saved.', 'ok');
    refresh();
  }

  async function resetVotes() {
    if (!confirm('Delete every ballot from every round? This cannot be undone.')) return;
    try {
      await T.deleteAllBallots();
    } catch (err) {
      return message('Could not delete ballots. ' + T.errorMessage(err, ''), 'bad');
    }
    message('All ballots deleted.', 'ok');
    refresh();
  }

  // ---------- tallies + ballots ----------

  function renderTallies() {
    var box = el.tallies;
    box.textContent = '';
    var s = state.sched;

    if (s.finished) {
      el['tally-round'].textContent = 'finished';
      return;
    }

    var row = state.bracket.tree[s.active] || [];
    el['tally-round'].textContent = T.roundLabel(row.length) + ', round ' + (s.active + 1);

    if (!row.length) {
      box.textContent = 'No matchups in this round.';
      return;
    }

    row.forEach(function (match, index) {
      var wrap = document.createElement('div');
      wrap.className = 'tally';

      var head = document.createElement('div');
      head.className = 'hint tally-label';
      head.textContent = T.matchLabel(row.length, index);
      wrap.appendChild(head);

      if (!match.a || !match.b) {
        var bye = document.createElement('div');
        bye.className = 'hint';
        bye.textContent = match.bye ? 'Bye - ' + match.winner + ' walks through.' : 'Waiting for earlier results.';
        wrap.appendChild(bye);
        box.appendChild(wrap);
        return;
      }

      var lead = match.votesA === match.votesB ? 0 : (match.votesA > match.votesB ? 1 : -1);
      wrap.appendChild(tallyRow(match.a, match.votesA, lead === 1));
      wrap.appendChild(tallyRow(match.b, match.votesB, lead === -1));

      if (match.votesA === match.votesB) {
        var tie = document.createElement('div');
        tie.className = 'tally-row tie-note';
        tie.textContent = 'Tied - coin flip decides: ' + (match.tie ? match.winner : 'on close');
        wrap.appendChild(tie);
      }

      box.appendChild(wrap);
    });
  }

  function tallyRow(name, votes, isLead) {
    var row = document.createElement('div');
    row.className = 'tally-row' + (isLead ? ' lead' : '');
    var label = document.createElement('span');
    label.textContent = name;
    var count = document.createElement('span');
    count.textContent = votes;
    row.appendChild(label);
    row.appendChild(count);
    return row;
  }

  function renderBallots() {
    var box = el.ballots;
    box.textContent = '';
    el['ballot-count'].textContent = state.ballots.length
      ? state.ballots.length + ' ballot' + (state.ballots.length === 1 ? '' : 's') + ' stored.'
      : 'No ballots yet.';

    if (!state.ballots.length) return;

    var table = document.createElement('table');
    table.className = 'plain';

    var head = document.createElement('tr');
    ['Round', 'Voter', 'Picks', ''].forEach(function (text) {
      var th = document.createElement('th');
      th.textContent = text;
      head.appendChild(th);
    });
    table.appendChild(head);

    var size = T.bracketSize((state.tournament.contestants || []).length);

    state.ballots.slice().sort(function (a, b) {
      return a.round - b.round || a.voter.localeCompare(b.voter);
    }).forEach(function (ballot) {
      var tr = document.createElement('tr');

      var roundCell = document.createElement('td');
      roundCell.textContent = T.roundLabel(size / Math.pow(2, ballot.round + 1));
      tr.appendChild(roundCell);

      var voterCell = document.createElement('td');
      voterCell.textContent = ballot.voter;
      tr.appendChild(voterCell);

      var picksCell = document.createElement('td');
      picksCell.textContent = (ballot.picks || []).join(' | ');
      tr.appendChild(picksCell);

      var actionCell = document.createElement('td');
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn small danger';
      del.textContent = 'Delete';
      del.addEventListener('click', function () { deleteBallot(ballot); });
      actionCell.appendChild(del);
      tr.appendChild(actionCell);

      table.appendChild(tr);
    });

    box.appendChild(table);
  }

  async function deleteBallot(ballot) {
    try {
      await T.deleteBallot(ballot.id);
    } catch (err) {
      return message('Could not delete that ballot. ' + T.errorMessage(err, ''), 'bad');
    }
    message('Deleted ballot of ' + ballot.voter + ' (round ' + (ballot.round + 1) + ').', 'ok');
    refresh();
  }
})();
