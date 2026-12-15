/* ============================================================
   Shared core: Supabase client, bracket maths, small helpers.
   Used by both the voting page and the admin page.
   No DOM code in here.
   ============================================================ */

window.T = (function () {
  'use strict';

  // ---------- connection ----------

  var config = window.TOURNAMENT_CONFIG || {};
  var looksUnconfigured =
    !config.supabaseUrl || !config.supabaseAnonKey ||
    /YOUR-PROJECT|YOUR-ANON-KEY/.test(config.supabaseUrl + config.supabaseAnonKey);

  var db = null;
  if (!looksUnconfigured && window.supabase) {
    db = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  }

  function configProblem() {
    if (looksUnconfigured) return 'config.js still has the placeholder values. Paste your Supabase URL and anon key there.';
    if (!window.supabase) return 'The Supabase library did not load. Check your internet connection and reload.';
    return null;
  }

  // ---------- names ----------

  function cleanName(s) {
    return String(s == null ? '' : s).trim();
  }

  // Name used for uniqueness: case and stray spaces should not create a second identity.
  function nameKey(s) {
    return cleanName(s).toLowerCase().replace(/\s+/g, ' ');
  }

  // ---------- bracket shape ----------

  // Next power of two that fits n players (2 -> 2, 5 -> 8, 9 -> 16, 17 -> 32).
  function bracketSize(n) {
    var size = 2;
    while (size < n) size *= 2;
    return size;
  }

  function totalRounds(n) {
    return Math.round(Math.log(bracketSize(n)) / Math.LN2);
  }

  // Classic seeding order for a bracket of the given size.
  // n = 8 gives [1,8,4,5,2,7,3,6]: seed 1 meets the weakest seed first.
  function slotOrder(size) {
    var arr = [1];
    while (arr.length < size) {
      var round = arr.length * 2;
      var next = [];
      for (var i = 0; i < arr.length; i++) {
        next.push(arr[i], round + 1 - arr[i]);
      }
      arr = next;
    }
    return arr;
  }

  function roundLabel(matchCount) {
    if (matchCount === 1) return 'Final';
    if (matchCount === 2) return 'Semifinals';
    if (matchCount === 4) return 'Quarterfinals';
    return 'Round of ' + matchCount * 2;
  }

  // Compact label: F, SF, QF, R16 ... used for match labels and placeholders.
  function roundTag(matchCount) {
    if (matchCount === 1) return 'F';
    if (matchCount === 2) return 'SF';
    if (matchCount === 4) return 'QF';
    return 'R' + matchCount * 2;
  }

  // Label shown in the bracket and admin tallies: QF1, SF2, R16-3, Final.
  function matchLabel(matchCount, index) {
    if (matchCount === 1) return 'Final';
    var tag = roundTag(matchCount);
    var n = index + 1;
    return tag.length > 2 ? tag + '-' + n : tag + n;
  }

  // Full name shown in the voting list: Quarterfinal #1, Semifinal #2, Final.
  function matchName(matchCount, index) {
    if (matchCount === 1) return 'Final';
    var round;
    if (matchCount === 2) round = 'Semifinal';
    else if (matchCount === 4) round = 'Quarterfinal';
    else round = 'Round of ' + matchCount * 2;
    return round + ' #' + (index + 1);
  }

  // ---------- coin flip ----------

  // Deterministic "coin flip": same matchup always gives the same winner on
  // every device, so nobody sees a different result. Used for ties and for
  // matchups with zero votes.
  function hashString(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function coinFlip(a, b, round, matchIndex) {
    return hashString([round, matchIndex, a, b].join('|')) % 2 === 0 ? a : b;
  }

  // ---------- bracket calculation ----------

  /**
   * @param contestants  ordered list of names (seed 1 first)
   * @param ballots      rows from the votes table (round, picks[])
   * @param activeRound  index of the round currently being voted on.
   *                     All rounds before it are finished; equal to total
   *                     rounds means the tournament is over.
   * @returns {size, rounds: [[match, ...], ...], champion}
   *          match = {round, index, a, b, aPlaceholder, bPlaceholder,
   *                   votesA, votesB, winner, decided, bye, tie, live}
   */
  function buildBracket(contestants, ballots, activeRound) {
    var list = contestants || [];
    var size = bracketSize(Math.max(list.length, 2));
    var rounds = totalRounds(size);
    var order = slotOrder(size);

    var byRound = {};
    for (var i = 0; i < (ballots || []).length; i++) {
      var ball = ballots[i];
      if (!byRound[ball.round]) byRound[ball.round] = [];
      byRound[ball.round].push(ball);
    }

    var tree = [];
    var prev = null;

    for (var r = 0; r < rounds; r++) {
      var count = size / Math.pow(2, r + 1);
      var row = [];

      for (var m = 0; m < count; m++) {
        var match = {
          round: r,
          index: m,
          a: null,
          b: null,
          aPlaceholder: 'TBD',
          bPlaceholder: 'TBD',
          votesA: 0,
          votesB: 0,
          winner: null,
          decided: false,
          bye: false,
          tie: false,
          live: r === activeRound
        };

        if (r === 0) {
          match.a = seedName(order[m * 2], list);
          match.b = seedName(order[m * 2 + 1], list);
          match.aPlaceholder = 'BYE';
          match.bPlaceholder = 'BYE';
        } else {
          var feederA = prev[m * 2];
          var feederB = prev[m * 2 + 1];
          match.a = feederA ? feederA.winner : null;
          match.b = feederB ? feederB.winner : null;
          match.aPlaceholder = 'Winner of ' + matchLabel(prev.length, m * 2);
          match.bPlaceholder = 'Winner of ' + matchLabel(prev.length, m * 2 + 1);
        }

        if (!match.a && !match.b) {
          match.decided = true;      // empty match, stays empty
        } else if (!match.a || !match.b) {
          match.decided = true;      // bye: the lone contestant walks through
          match.bye = true;
          match.winner = match.a || match.b;
        } else {
          var roundBallots = byRound[r] || [];
          for (var k = 0; k < roundBallots.length; k++) {
            var pick = (roundBallots[k].picks || [])[m];
            if (pick === match.a) match.votesA++;
            else if (pick === match.b) match.votesB++;
          }

          if (r < activeRound) {
            // Round is over - decide it.
            match.decided = true;
            if (match.votesA === match.votesB) {
              match.tie = true;
              match.winner = coinFlip(match.a, match.b, r, m);
            } else {
              match.winner = match.votesA > match.votesB ? match.a : match.b;
            }
          }
        }

        row.push(match);
      }

      tree.push(row);
      prev = row;
    }

    var lastRound = tree[rounds - 1];
    return {
      size: size,
      rounds: rounds,
      tree: tree,
      champion: lastRound && lastRound[0] ? lastRound[0].winner : null
    };
  }

  function seedName(seedNumber, contestants) {
    if (seedNumber > contestants.length) return null;
    var name = cleanName(contestants[seedNumber - 1]);
    return name || null;
  }

  // ---------- schedule ----------

  /**
   * Which round is actually live right now.
   * Rounds start on their scheduled time, but the admin can push ahead (force).
   * current_round acts as a floor; the schedule can only move us forward too.
   */
  function schedule(tournament, now) {
    var rounds = totalRounds((tournament.contestants || []).length);
    var starts = tournament.round_start || [];
    var finished = tournament.current_round >= rounds;

    var startedByTime = 0;
    for (var i = 0; i < rounds; i++) {
      var ts = starts[i];
      if (ts && new Date(ts).getTime() <= now) startedByTime = i + 1;
    }

    var active = finished
      ? rounds
      : Math.min(rounds - 1, Math.max(tournament.current_round || 0, Math.max(0, startedByTime - 1)));

    var nextStart = (!finished && active + 1 < rounds) ? (starts[active + 1] || null) : null;

    return {
      rounds: rounds,
      active: active,
      finished: finished,
      nextStart: nextStart ? new Date(nextStart) : null
    };
  }

  function matchCountForRound(tournament, round) {
    return bracketSize((tournament.contestants || []).length) / Math.pow(2, round + 1);
  }

  // ---------- data access ----------

  async function loadTournament() {
    var res = await db.from('tournament').select('*').eq('id', 1).single();
    if (res.error) throw res.error;
    return res.data;
  }

  async function loadBallots() {
    var res = await db.from('votes').select('id, round, voter, voter_key, picks, updated_at').order('voter');
    if (res.error) throw res.error;
    return res.data || [];
  }

  async function saveBallot(round, voter, picks) {
    var res = await db.from('votes').upsert(
      { round: round, voter: cleanName(voter), voter_key: nameKey(voter), picks: picks },
      { onConflict: 'round,voter_key' }
    ).select().single();
    if (res.error) throw res.error;
    return res.data;
  }

  async function deleteBallot(id) {
    var res = await db.from('votes').delete().eq('id', id);
    if (res.error) throw res.error;
  }

  async function deleteAllBallots() {
    var res = await db.from('votes').delete().gte('id', 0);
    if (res.error) throw res.error;
  }

  async function saveTournament(fields) {
    var res = await db.from('tournament').update(fields).eq('id', 1).select().single();
    if (res.error) throw res.error;
    return res.data;
  }

  // ---------- formatting ----------

  function formatDateTime(date) {
    if (!(date instanceof Date) || isNaN(date.getTime())) return '';
    return date.toLocaleString(undefined, {
      weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function formatCountdown(ms) {
    if (ms <= 0) return 'now';
    var mins = Math.floor(ms / 60000);
    var days = Math.floor(mins / 1440);
    var hours = Math.floor((mins % 1440) / 60);
    var rest = mins % 60;
    if (days > 0) return days + 'd ' + hours + 'h';
    if (hours > 0) return hours + 'h ' + rest + 'm';
    if (mins > 0) return rest + 'm';
    return Math.floor(ms / 1000) + 's';
  }

  // Local <input type="datetime-local"> value -> ISO string, '' -> null
  function localInputToIso(value) {
    if (!value) return null;
    var d = new Date(value);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }

  // ISO string -> value for <input type="datetime-local">
  function isoToLocalInput(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function errorMessage(err, fallback) {
    if (!err) return fallback;
    var msg = err.message || String(err);
    if (/row-level security/i.test(msg)) {
      return msg + ' (Database rules blocked this. If you are the admin, sign in again.)';
    }
    if (/JWT|token/i.test(msg) && /expired|invalid/i.test(msg)) {
      return 'Your admin session expired. Please sign in again.';
    }
    return msg;
  }

  return {
    db: db,
    configProblem: configProblem,
    cleanName: cleanName,
    nameKey: nameKey,
    bracketSize: bracketSize,
    totalRounds: totalRounds,
    slotOrder: slotOrder,
    roundLabel: roundLabel,
    matchLabel: matchLabel,
    matchName: matchName,
    buildBracket: buildBracket,
    schedule: schedule,
    matchCountForRound: matchCountForRound,
    loadTournament: loadTournament,
    loadBallots: loadBallots,
    saveBallot: saveBallot,
    deleteBallot: deleteBallot,
    deleteAllBallots: deleteAllBallots,
    saveTournament: saveTournament,
    formatDateTime: formatDateTime,
    formatCountdown: formatCountdown,
    localInputToIso: localInputToIso,
    isoToLocalInput: isoToLocalInput,
    errorMessage: errorMessage
  };
})();
