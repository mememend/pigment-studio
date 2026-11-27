import { clamp } from './utils.js';

const BROKER = 'wss://broker.emqx.io:8084/mqtt';
const THEMES = [
  'Дракон на скейтборде', 'Космический кит', 'Город под дождём', 'Кот-детектив',
  'Робот сажает цветы', 'Подводный экспресс', 'Ведьма на велосипеде', 'Закат на другой планете',
  'Рыцарь и пылесос', 'Пиратский хомяк', 'Неоновый лес', 'Слон в чайной чашке',
  'Медуза в облаках', 'Улитка-космонавт', 'Чайный дракон', 'Город из книг',
  'Лиса и северное сияние', 'Паровой кактус', 'Дождь из звёзд', 'Пельмень-супергерой',
  'Птица из бумаги', 'Портрет в стиле поп-арт', 'Тихий японский сад', 'Кибер-самурай',
  'Пляж на Луне', 'Жираф в метро', 'Ледяной феникс', 'Утренний рынок',
];

const uid = (n = 8) => Math.random().toString(36).slice(2, 2 + n);
const code6 = () => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 5 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
};
const fmt = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export function createBattle({ captureArtwork, toast, onRoundStart }) {
  const $ = (id) => document.getElementById(id);
  const el = {
    dialog: $('battleDialog'),
    home: $('battleHome'),
    room: $('battleRoom'),
    close: $('battleClose'),
    nick: $('battleNick'),
    rounds: $('battleRounds'),
    minutes: $('battleMinutes'),
    create: $('battleCreate'),
    join: $('battleJoin'),
    codeInput: $('battleCodeInput'),
    net: $('battleNet'),
    codeLabel: $('battleCodeLabel'),
    copy: $('battleCopy'),
    status: $('battleStatus'),
    prompt: $('battlePrompt'),
    timer: $('battleTimer'),
    grid: $('battleGrid'),
    players: $('battlePlayers'),
    actions: $('battleActions'),
    hint: $('battleHint'),
    bar: $('battleBar'),
    barPrompt: $('barPrompt'),
    barTimer: $('barTimer'),
    barSubmit: $('barSubmit'),
    barOpen: $('barOpen'),
    button: $('battleBtn'),
    dot: $('battleDot'),
  };

  let client = null;
  let connected = false;
  let netState = 'idle';
  let session = null;
  let room = null;
  let entries = new Map();
  let offset = 0;
  let hostTimer = null;
  let tickTimer = null;
  let joinTimer = null;
  let joinTries = 0;
  let pending = null;
  let lastStatus = '';
  let lastRoundSeen = -1;
  let gridSig = '';
  let playersSig = '';
  let leaving = false;

  const base = (code) => `pigment/battle/v1/${code}`;

  function setNet(state, text) {
    netState = state;
    if (!el.net) return;
    el.net.textContent = text || { idle: '', connecting: 'Подключение…', online: 'На связи', offline: 'Нет связи', error: 'Ошибка сети' }[state] || '';
    el.net.className = `battle-net ${state}`;
  }

  function ensureClient() {
    if (client) return;
    if (typeof window.mqtt === 'undefined') {
      setNet('error', 'Онлайн недоступен');
      toast('Не загрузился модуль онлайна');
      return;
    }
    setNet('connecting');
    client = window.mqtt.connect(BROKER, {
      clientId: `pigment_${uid(10)}`,
      clean: true,
      connectTimeout: 12000,
      reconnectPeriod: 3000,
      keepalive: 30,
    });
    client.on('connect', () => {
      connected = true;
      setNet('online');
      if (session) subscribeRoom();
      if (pending) {
        const fn = pending;
        pending = null;
        fn();
      }
      if (session?.isHost && room) publishState();
    });
    client.on('close', () => {
      connected = false;
      setNet('offline');
    });
    client.on('error', () => {
      connected = false;
      setNet('error');
    });
    client.on('message', (topic, payload) => {
      try {
        handleMessage(topic, payload.toString());
      } catch {
        /* ignore malformed payloads */
      }
    });
  }

  function subscribeRoom() {
    if (!client || !session) return;
    const p = base(session.code);
    client.subscribe(`${p}/state`, { qos: 1 });
    client.subscribe(`${p}/entry/+`, { qos: 1 });
    if (session.isHost) client.subscribe(`${p}/action`, { qos: 1 });
  }

  function publish(topic, msg, retain = false) {
    if (!client || !connected) return false;
    client.publish(topic, JSON.stringify(msg), { qos: 1, retain });
    return true;
  }

  function publishState() {
    if (!client || !connected || !session?.isHost || !room) return;
    const p = base(session.code);
    client.publish(`${p}/state`, JSON.stringify(publicState()), { qos: 1, retain: true });
  }

  function publicState() {
    return {
      code: room.code,
      hostId: room.hostId,
      hostNick: room.hostNick,
      status: room.status,
      round: room.round,
      totalRounds: room.totalRounds,
      minutes: room.minutes,
      theme: room.theme,
      playEndsAt: room.playEndsAt,
      voteEndsAt: room.voteEndsAt,
      now: Date.now(),
      players: (room.players || []).map(({ id, nick, score }) => ({ id, nick, score })),
      submitted: Object.keys(room.submissions || {}),
      votesCount: Object.keys(room.votes || {}).length,
      lastVotes: room.lastVotes || {},
    };
  }

  function handleMessage(topic, text) {
    if (!session) return;
    const p = base(session.code);
    if (topic === `${p}/state` && !session.isHost) {
      const state = JSON.parse(text);
      if (!state || typeof state !== 'object') return;
      offset = state.now - Date.now();
      applyRemote(state);
    } else if (topic.startsWith(`${p}/entry/`) && !session.isHost) {
      const payload = JSON.parse(text);
      if (!payload || !payload.image) return;
      entries.set(topic.slice(`${p}/entry/`.length), payload);
      if (room && payload.round === room.round && ['voting', 'results', 'finished'].includes(room.status)) {
        renderGrid(true);
      }
    } else if (topic === `${p}/action` && session.isHost) {
      handleAction(JSON.parse(text));
    }
  }

  function applyRemote(state) {
    room = state;
    if (state.status === 'closed') {
      entries.clear();
    }
    render();
  }

  /* ---------------- host actions ---------------- */

  function handleAction(msg) {
    if (!room || !msg || typeof msg !== 'object') return;
    if (msg.type === 'join') {
      if (!msg.playerId || !msg.token || !msg.nick) return;
      const player = room.players.find((p) => p.id === msg.playerId);
      if (player) {
        player.nick = String(msg.nick).slice(0, 18);
      } else {
        if (room.players.length >= 8) return;
        room.players.push({
          id: String(msg.playerId),
          token: String(msg.token),
          nick: String(msg.nick).slice(0, 18) || 'Художник',
          score: 0,
        });
      }
      commit();
      return;
    }
    if (msg.type === 'leave' && msg.from) {
      const player = room.players.find((p) => p.id === msg.from && p.token === msg.token);
      if (!player) return;
      if (player.id === room.hostId) {
        room.status = 'closed';
        commit();
      } else {
        room.players = room.players.filter((p) => p.id !== player.id);
        delete room.votes[player.id];
        commit();
      }
      return;
    }
    const player = room.players.find((p) => p.id === msg.from && p.token === msg.token);
    if (!player) return;

    if (msg.type === 'submit' && room.status === 'playing') {
      if (typeof msg.image === 'string' && msg.image.length < 900000 && !room.submissions[player.id]) {
        room.submissions[player.id] = { image: msg.image, at: Date.now() };
        const all = room.players.every((p) => room.submissions[p.id]);
        if (all) toVoting();
        else commit();
      }
    } else if (msg.type === 'finish' && room.status === 'playing') {
      if (msg.from === room.hostId) toVoting();
    } else if (msg.type === 'vote' && room.status === 'voting') {
      const target = String(msg.target || '');
      if (room.submissions[target] && target !== player.id && !room.votes[player.id]) {
        room.votes[player.id] = target;
        if (Object.keys(room.votes).length >= room.players.length) finalizeRound();
        else commit();
      }
    } else if (msg.type === 'next' && room.status === 'results' && msg.from === room.hostId) {
      startRound();
    } else if (msg.type === 'finish-vote' && room.status === 'voting' && msg.from === room.hostId) {
      finalizeRound();
    } else if (msg.type === 'restart' && room.status === 'finished' && msg.from === room.hostId) {
      newGame();
    } else if (msg.type === 'settings' && room.status === 'lobby' && msg.from === room.hostId) {
      room.totalRounds = clamp(Number(msg.rounds) || room.totalRounds, 1, 7);
      room.minutes = clamp(Number(msg.minutes) || room.minutes, 1, 15);
      commit();
    }
  }

  function clearEntries() {
    if (!client || !session?.isHost) return;
    const p = base(session.code);
    for (const player of room.players) {
      client.publish(`${p}/entry/${player.id}`, '', { qos: 1, retain: true });
    }
    entries.clear();
  }

  function startRound() {
    clearEntries();
    room.round += 1;
    room.status = 'playing';
    room.theme = THEMES[Math.floor(Math.random() * THEMES.length)];
    room.submissions = {};
    room.votes = {};
    room.lastVotes = {};
    room.playEndsAt = Date.now() + room.minutes * 60000;
    room.voteEndsAt = 0;
    commit();
  }

  function toVoting() {
    room.status = 'voting';
    room.voteEndsAt = Date.now() + 45000;
    room.votes = {};
    room.lastVotes = {};
    if (client) {
      const p = base(session.code);
      for (const [pid, sub] of Object.entries(room.submissions)) {
        client.publish(`${p}/entry/${pid}`, JSON.stringify({ round: room.round, image: sub.image }), { qos: 1, retain: true });
      }
    }
    commit();
  }

  function finalizeRound() {
    const counts = {};
    for (const target of Object.values(room.votes)) counts[target] = (counts[target] || 0) + 1;
    for (const [pid, n] of Object.entries(counts)) {
      const player = room.players.find((p) => p.id === pid);
      if (player) player.score += n;
    }
    room.lastVotes = counts;
    room.status = room.round >= room.totalRounds ? 'finished' : 'results';
    room.voteEndsAt = 0;
    commit();
  }

  function newGame() {
    room.round = 0;
    room.status = 'lobby';
    room.theme = '';
    room.submissions = {};
    room.votes = {};
    room.lastVotes = {};
    room.playEndsAt = 0;
    room.voteEndsAt = 0;
    room.players.forEach((p) => { p.score = 0; });
    clearEntries();
    commit();
  }

  function commit() {
    if (!room) return;
    room.now = Date.now();
    publishState();
    render();
  }

  function hostTick() {
    if (!session?.isHost || !room) return;
    const now = Date.now();
    if (room.status === 'playing' && room.playEndsAt && now >= room.playEndsAt) {
      if (Object.keys(room.submissions).length) toVoting();
      else {
        room.status = 'lobby';
        room.round = Math.max(0, room.round - 1);
        commit();
        toast('Раунд пропущен: нет работ');
      }
    } else if (room.status === 'voting' && room.voteEndsAt && now >= room.voteEndsAt) {
      finalizeRound();
    } else if (room.status === 'playing' || room.status === 'voting') {
      /* heartbeat keeps timers fresh for late joiners */
    }
  }

  /* ---------------- session ---------------- */

  function nick() {
    return (el.nick.value || '').trim().slice(0, 18) || 'Художник';
  }

  function createRoom() {
    const start = () => {
      ensureClient();
      const code = code6();
      const playerId = uid(8);
      session = { code, playerId, token: uid(12), nick: nick(), isHost: true };
      room = {
        code,
        hostId: playerId,
        hostNick: session.nick,
        status: 'lobby',
        round: 0,
        totalRounds: Number(el.rounds.value) || 3,
        minutes: Number(el.minutes.value) || 5,
        theme: '',
        playEndsAt: 0,
        voteEndsAt: 0,
        players: [{ id: playerId, token: session.token, nick: session.nick, score: 0 }],
        submissions: {},
        votes: {},
        lastVotes: {},
      };
      lastRoundSeen = -1;
      lastStatus = '';
      subscribeRoom();
      startHostLoop();
      commit();
      render();
      toast(`Комната ${code} создана`);
    };
    if (!connected) {
      ensureClient();
      pending = start;
      toast('Подключаемся к серверу…');
      return;
    }
    start();
  }

  function joinRoom() {
    const code = (el.codeInput.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) {
      toast('Введите код комнаты');
      return;
    }
    const start = () => {
      ensureClient();
      session = { code, playerId: uid(8), token: uid(12), nick: nick(), isHost: false };
      room = null;
      entries.clear();
      lastRoundSeen = -1;
      lastStatus = '';
      gridSig = '';
      playersSig = '';
      subscribeRoom();
      render();
      joinTries = 0;
      if (joinTimer) clearInterval(joinTimer);
      const sendJoin = () => {
        if (!session || session.isHost) return;
        publish(`${base(session.code)}/action`, { type: 'join', playerId: session.playerId, token: session.token, nick: session.nick });
        joinTries += 1;
        if (joinTries >= 5 && !room) {
          clearInterval(joinTimer);
          joinTimer = null;
          el.hint.textContent = 'Ведущий не отвечает. Проверьте код или попросите создать комнату заново.';
        }
      };
      sendJoin();
      joinTimer = setInterval(sendJoin, 3000);
    };
    if (!connected) {
      ensureClient();
      pending = start;
      toast('Подключаемся к серверу…');
      return;
    }
    start();
  }

  function leaveRoom() {
    if (leaving) return;
    leaving = true;
    if (session && connected) {
      const action = { type: 'leave', from: session.playerId, token: session.token };
      publish(`${base(session.code)}/action`, action);
      if (session.isHost && room) {
        room.status = 'closed';
        publishState();
      }
      if (client) client.unsubscribe(`${base(session.code)}/#`);
    }
    if (joinTimer) clearInterval(joinTimer);
    joinTimer = null;
    clearInterval(hostTimer);
    hostTimer = null;
    session = null;
    room = null;
    entries.clear();
    el.codeInput.value = '';
    el.hint.textContent = '';
    hideBar();
    leaving = false;
    render();
  }

  /* ---------------- capture & submit ---------------- */

  function submitMine() {
    if (!room || !session) return;
    if (room.status !== 'playing') return;
    if (room.submitted?.includes(session.playerId)) return;
    const image = captureArtwork();
    if (!image) {
      toast('Не удалось подготовить работу');
      return;
    }
    if (session.isHost) {
      if (room.submissions[session.playerId]) return;
      room.submissions[session.playerId] = { image, at: Date.now() };
      if (room.players.every((p) => room.submissions[p.id])) toVoting();
      else commit();
    } else {
      publish(`${base(session.code)}/action`, { type: 'submit', from: session.playerId, token: session.token, image });
      room.submitted = [...(room.submitted || []), session.playerId];
      render();
      toast('Работа отправлена');
    }
  }

  function castVote(target) {
    if (!room || !session || room.status !== 'voting') return;
    if (target === session.playerId) return;
    if (session.isHost) {
      if (room.votes[session.playerId]) return;
      room.votes[session.playerId] = target;
      if (Object.keys(room.votes).length >= room.players.length) finalizeRound();
      else commit();
    } else {
      publish(`${base(session.code)}/action`, { type: 'vote', from: session.playerId, token: session.token, target });
      room.votesCount = (room.votesCount || 0) + 1;
      room.myVote = target;
      render();
      toast('Голос учтён');
    }
  }

  function hostCommand(type, extra = {}) {
    if (!session?.isHost) return;
    if (type === 'start') startRound();
    else if (type === 'finish') toVoting();
    else if (type === 'finalize') finalizeRound();
    else if (type === 'next') startRound();
    else if (type === 'restart') newGame();
    else if (type === 'settings') {
      room.totalRounds = clamp(Number(extra.rounds) || room.totalRounds, 1, 7);
      room.minutes = clamp(Number(extra.minutes) || room.minutes, 1, 15);
      commit();
    }
  }

  /* ---------------- render ---------------- */

  function render() {
    const hasSession = !!session;
    el.home.hidden = hasSession;
    el.room.hidden = !hasSession;
    el.button?.classList.toggle('live', hasSession);
    el.dot?.classList.toggle('on', !!hasSession && !!room);
    if (!hasSession) {
      hideBar();
      return;
    }
    if (!room) {
      el.codeLabel.textContent = session.code;
      el.status.textContent = 'Подключение…';
      el.grid.textContent = '';
      el.players.textContent = '';
      el.actions.textContent = '';
      el.prompt.hidden = true;
      el.timer.hidden = true;
      el.hint.textContent = 'Ждём ответа ведущего…';
      el.room.hidden = false;
      hideBar();
      return;
    }

    el.codeLabel.textContent = room.code;
    el.status.textContent = statusText(room);
    el.hint.textContent = hintText(room);

    const inRound = room.status === 'playing';
    el.prompt.hidden = !inRound;
    el.timer.hidden = !(room.status === 'playing' || room.status === 'voting');
    if (inRound) el.prompt.textContent = `Тема: ${room.theme}`;

    renderPlayers();
    renderGrid();
    renderActions();
    updateBar();
    updateTimer();
    handleTransitions();
  }

  function statusText(r) {
    if (r.status === 'lobby') return 'Лобби';
    if (r.status === 'playing') return `Раунд ${r.round} из ${r.totalRounds}`;
    if (r.status === 'voting') return 'Голосование';
    if (r.status === 'results') return `Итоги раунда ${r.round}`;
    if (r.status === 'finished') return 'Батл завершён';
    if (r.status === 'closed') return 'Комната закрыта';
    return 'Лобби';
  }

  function hintText(r) {
    if (r.status === 'lobby') {
      return session.isHost ? 'Поделитесь кодом или ссылкой. Начать можно одному.' : 'Ждём, когда ведущий начнёт батл.';
    }
    if (r.status === 'playing') return session.isHost ? 'Сдайте работу — и раунд перейдёт к голосованию.' : 'Рисуйте на холсте. Кнопка «Сдать» — в панели сверху.';
    if (r.status === 'voting') return 'Выберите лучшую работу. Свою выбрать нельзя.';
    if (r.status === 'closed') return 'Ведущий закрыл комнату.';
    return '';
  }

  function renderPlayers() {
    const sig = JSON.stringify(room.players.map((p) => [p.id, p.nick, p.score])) + room.hostId;
    if (sig === playersSig) return;
    playersSig = sig;
    el.players.textContent = '';
    const sorted = [...room.players].sort((a, b) => b.score - a.score);
    for (const p of sorted) {
      const li = document.createElement('li');
      li.className = 'battle-player';
      const name = document.createElement('span');
      name.className = 'bp-name';
      name.textContent = `${p.nick}${p.id === session.playerId ? ' (вы)' : ''}`;
      const meta = document.createElement('span');
      meta.className = 'bp-meta';
      const scored = room.status !== 'playing' && room.status !== 'lobby';
      meta.textContent = `${p.id === room.hostId ? 'ведущий · ' : ''}${scored ? `${p.score} очк.` : ''}`;
      li.append(name, meta);
      el.players.appendChild(li);
    }
  }

  function entryImage(pid) {
    const e = entries.get(pid);
    if (!e || e.round !== room.round) return null;
    return e.image;
  }

  function renderGrid(force = false) {
    const sig = [room.status, room.round, JSON.stringify(room.submitted), room.votesCount, JSON.stringify(room.lastVotes)].join('|');
    if (!force && sig === gridSig) return;
    gridSig = sig;
    el.grid.textContent = '';

    if (room.status === 'playing') {
      const total = room.players.length;
      const done = room.submitted?.length || 0;
      const info = document.createElement('div');
      info.className = 'battle-progress';
      info.textContent = `Сдали работы: ${done} из ${total}`;
      el.grid.appendChild(info);
      const dots = document.createElement('div');
      dots.className = 'battle-dots';
      room.players.forEach((p) => {
        const d = document.createElement('span');
        d.className = `bdot${room.submitted?.includes(p.id) ? ' done' : ''}`;
        d.title = p.nick;
        d.textContent = p.nick.slice(0, 1).toUpperCase();
        dots.appendChild(d);
      });
      el.grid.appendChild(dots);
      return;
    }

    if (!['voting', 'results', 'finished'].includes(room.status)) return;

    const votedFor = session.isHost ? room.votes?.[session.playerId] : room.myVote;
    const cards = Object.keys(room.submissions || {}).length
      ? Object.keys(room.submissions)
      : [...entries.keys()];
    if (!cards.length) return;

    for (const pid of cards) {
      const player = room.players.find((p) => p.id === pid);
      const card = document.createElement('div');
      card.className = 'battle-card';
      if (pid === session.playerId) card.classList.add('mine');
      const imgWrap = document.createElement('div');
      imgWrap.className = 'bc-img';
      const image = entryImage(pid);
      if (image) {
        const img = document.createElement('img');
        img.src = image;
        img.alt = `Работа ${player?.nick || ''}`;
        img.loading = 'lazy';
        imgWrap.appendChild(img);
      } else {
        const wait = document.createElement('span');
        wait.className = 'bc-wait';
        wait.textContent = 'загрузка…';
        imgWrap.appendChild(wait);
      }
      card.appendChild(imgWrap);

      const foot = document.createElement('div');
      foot.className = 'bc-foot';
      const votes = room.lastVotes?.[pid] || 0;
      const label = document.createElement('span');
      label.className = 'bc-name';
      if (['results', 'finished'].includes(room.status)) {
        label.textContent = `${player?.nick || 'Художник'} · ${votes} голос.`;
      } else {
        label.textContent = pid === session.playerId ? 'Ваша работа' : 'Работа участника';
      }
      foot.appendChild(label);

      if (room.status === 'voting') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mini-btn vote-btn';
        if (pid === session.playerId) {
          btn.disabled = true;
          btn.textContent = 'Своя';
        } else if (votedFor) {
          btn.disabled = true;
          btn.textContent = votedFor === pid ? 'Ваш голос' : 'Голос отдан';
        } else {
          btn.textContent = 'Голосовать';
          btn.addEventListener('click', () => castVote(pid));
        }
        foot.appendChild(btn);
      }
      card.appendChild(foot);
      if (room.status !== 'voting' && votes > 0 && Object.entries(room.lastVotes || {}).every(([, n]) => n <= votes)) {
        card.classList.add('winner');
      }
      el.grid.appendChild(card);
    }
  }

  function renderActions() {
    el.actions.textContent = '';
    if (!session) return;
    const add = (label, cls, handler) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.addEventListener('click', handler);
      el.actions.appendChild(b);
      return b;
    };

    if (room.status === 'lobby') {
      if (session.isHost) {
        const rounds = document.createElement('select');
        rounds.className = 'battle-select';
        rounds.innerHTML = '';
        [1, 3, 5, 7].forEach((n) => {
          const opt = document.createElement('option');
          opt.value = n;
          opt.textContent = `${n} ${n === 1 ? 'раунд' : n < 5 ? 'раунда' : 'раундов'}`;
          if (n === room.totalRounds) opt.selected = true;
          rounds.appendChild(opt);
        });
        const minutes = document.createElement('select');
        minutes.className = 'battle-select';
        [2, 5, 10].forEach((n) => {
          const opt = document.createElement('option');
          opt.value = n;
          opt.textContent = `${n} мин`;
          if (n === room.minutes) opt.selected = true;
          minutes.appendChild(opt);
        });
        const apply = () => hostCommand('settings', { rounds: rounds.value, minutes: minutes.value });
        rounds.addEventListener('change', apply);
        minutes.addEventListener('change', apply);
        el.actions.append(rounds, minutes);
        add('Начать батл', 'btn primary', () => hostCommand('start'));
      } else {
        const wait = document.createElement('span');
        wait.className = 'battle-wait';
        wait.textContent = 'Ждём старта от ведущего…';
        el.actions.appendChild(wait);
      }
    } else if (room.status === 'playing') {
      const submitted = room.submitted?.includes(session.playerId);
      const btn = add(submitted ? 'Работа сдана' : 'Сдать работу', 'btn primary', submitMine);
      btn.disabled = submitted;
      if (session.isHost) add('Завершить раунд', 'btn ghost', () => hostCommand('finish'));
    } else if (room.status === 'voting') {
      const done = session.isHost ? room.votes?.[session.playerId] : room.myVote;
      const info = document.createElement('span');
      info.className = 'battle-wait';
      info.textContent = done ? 'Голос отдан. Ждём остальных.' : 'Выберите работу на сетке выше.';
      el.actions.appendChild(info);
      if (session.isHost) add('Завершить голосование', 'btn ghost', () => hostCommand('finalize'));
    } else if (room.status === 'results') {
      if (session.isHost) add('Следующий раунд', 'btn primary', () => hostCommand('next'));
      else {
        const wait = document.createElement('span');
        wait.className = 'battle-wait';
        wait.textContent = 'Ждём следующий раунд…';
        el.actions.appendChild(wait);
      }
    } else if (room.status === 'finished') {
      if (session.isHost) add('Новая игра', 'btn primary', () => hostCommand('restart'));
    }
    add('Выйти из комнаты', 'btn ghost battle-leave', leaveRoom);
  }

  function handleTransitions() {
    if (!room) return;
    const wasStatus = lastStatus;
    lastStatus = room.status;
    if (room.status === 'playing' && room.round !== lastRoundSeen) {
      lastRoundSeen = room.round;
      if (typeof onRoundStart === 'function') onRoundStart(room.theme);
      if (el.dialog.open) el.dialog.close();
      toast(`Раунд ${room.round}: ${room.theme}`);
    }
    if (room.status === 'voting' && wasStatus !== 'voting') {
      toast('Время вышло — голосуем!');
      if (!el.dialog.open) el.dialog.showModal();
    }
    if (['results', 'finished'].includes(room.status) && wasStatus !== room.status) {
      toast(room.status === 'finished' ? 'Батл завершён' : 'Итоги раунда готовы');
      if (!el.dialog.open) el.dialog.showModal();
    }
    if (room.status === 'closed') {
      hideBar();
    }
  }

  /* ---------------- bar & timer ---------------- */

  function remaining(endsAt) {
    if (!endsAt) return 0;
    return endsAt - (Date.now() + offset);
  }

  function updateBar() {
    if (!room) return hideBar();
    const live = ['playing', 'voting'].includes(room.status);
    el.bar.hidden = !live;
    document.body.classList.toggle('battle-live', live);
    if (!live) return;
    el.barPrompt.textContent = room.status === 'voting' ? 'Голосование' : room.theme;
    const submitted = room.submitted?.includes(session.playerId);
    if (room.status === 'playing') {
      el.barSubmit.hidden = false;
      el.barSubmit.textContent = submitted ? 'Сдано' : 'Сдать';
      el.barSubmit.disabled = !!submitted;
    } else {
      el.barSubmit.hidden = false;
      el.barSubmit.textContent = 'Голосовать';
      el.barSubmit.disabled = false;
    }
  }

  function hideBar() {
    el.bar.hidden = true;
    document.body.classList.remove('battle-live');
  }

  function updateTimer() {
    if (!room) return;
    const activePhase = room.status === 'playing' || room.status === 'voting';
    el.timer.hidden = !activePhase;
    const endsAt = room.status === 'playing' ? room.playEndsAt : room.voteEndsAt;
    const left = remaining(endsAt);
    if (activePhase) {
      el.timer.textContent = fmt(left);
      el.timer.classList.toggle('urgent', left < 30000);
      el.barTimer.textContent = fmt(left);
      el.barTimer.classList.toggle('urgent', left < 30000);
    }
  }

  function tick() {
    if (!session) return;
    if (room) {
      updateTimer();
      if (room.status === 'voting') updateBar();
    }
    if (session.isHost) hostTick();
  }

  function startHostLoop() {
    if (hostTimer) clearInterval(hostTimer);
    hostTimer = setInterval(tick, 1000);
  }

  /* ---------------- public API ---------------- */

  function open() {
    ensureClient();
    if (session && room) render();
    el.dialog.showModal();
  }

  function init() {
    el.button?.addEventListener('click', open);
    el.close?.addEventListener('click', () => el.dialog.close());
    el.create?.addEventListener('click', createRoom);
    el.join?.addEventListener('click', joinRoom);
    el.codeInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') joinRoom();
    });
    el.copy?.addEventListener('click', async () => {
      if (!session) return;
      const link = `${location.origin}${location.pathname}?battle=${session.code}`;
      try {
        await navigator.clipboard.writeText(link);
        toast('Ссылка скопирована');
      } catch {
        toast(link);
      }
    });
    el.barOpen?.addEventListener('click', open);
    el.barSubmit?.addEventListener('click', () => {
      if (!room) return;
      if (room.status === 'voting') open();
      else submitMine();
    });
    el.dialog?.addEventListener('close', () => {});
    tickTimer = setInterval(tick, 500);

    const params = new URLSearchParams(location.search);
    const invite = (params.get('battle') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (invite.length >= 4) {
      el.codeInput.value = invite;
      ensureClient();
      setTimeout(() => {
        el.dialog.showModal();
        toast(`Вас пригласили в комнату ${invite}`);
      }, 300);
    }
  }

  init();

  return {
    open,
    leave: leaveRoom,
    isActive: () => !!session,
    getRoom: () => room,
  };
}
