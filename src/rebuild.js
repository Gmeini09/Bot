'use strict';
// One-time rebuild of a server from scratch (owner's wish): new roles and channels, then every old channel
// and every old role the bot may delete is removed. Settings, texts and products are copied from the old main server.
// Progress is stored, so a crash or restart halfway continues instead of creating everything twice.
const { PermissionsBitField } = require('discord.js');
const { postAll } = require('./setup');

const TARGET = '1531989453168578650'; // XV¥ Kaiserreich – the new main server
const SOURCE = '1553861110866911253'; // old main server: settings and products are copied from here
const VERSION = 1;

const B = { ADMIN: 1n << 3n, VIEW: 1n << 10n, SEND: 1n << 11n, HISTORY: 1n << 16n, CONNECT: 1n << 20n, SPEAK: 1n << 21n, REACT: 1n << 6n, THREADS: 1n << 38n };
// kick, ban, timeout, manage messages, view audit log, manage nicknames
const MOD_PERMS = (1n << 1n) | (1n << 2n) | (1n << 40n) | (1n << 13n) | (1n << 7n) | (1n << 27n);

const ROLES = [
  { key: 'kaiser', name: '👑・KAISER', color: 0xc9a227, hoist: true, permissions: B.ADMIN },
  { key: 'mod', name: '🛡️・MOD', color: 0x3498db, hoist: true, permissions: MOD_PERMS },
  { key: 'kunde', name: '💎・KUNDE', color: 0x9b59b6, hoist: true, permissions: 0n },
  { key: 'mitglied', name: '✅・MITGLIED', color: 0x95a5a6, hoist: false, permissions: 0n },
  { key: 'giveaway', name: 'giveaway perms', color: 0, hoist: false, permissions: 0n },
];

// access: public = everyone reads, members = verified only, team = team only, hidden = nobody (bot opens tickets itself)
// write: whether the people who see it may write
const LAYOUT = [
  { key: 'catStart', name: '📌 START', access: 'public', channels: [
    { key: 'willkommen', name: '👋┇willkommen', write: false },
    { key: 'regeln', name: '📜┇regeln', write: false },
    { key: 'news', name: '📢┇ankündigungen', write: false },
  ] },
  { key: 'catShop', name: '🛒 SHOP', access: 'members', channels: [
    { key: 'shop', name: '🛍️┇shop', write: false },
    { key: 'support', name: '🎫┇support', write: false },
    { key: 'bewertungen', name: '⭐┇bewertungen', write: false },
    { key: 'giveaways', name: '🎁┇giveaways', write: false },
    { key: 'mitglieder', name: '👥┇mitglieder', write: false },
  ] },
  { key: 'catCommunity', name: '💬 COMMUNITY', access: 'members', channels: [
    { key: 'chat', name: '💬┇chat', write: true },
    { key: 'showcase', name: '📷┇showcase', write: true },
  ] },
  { key: 'catTickets', name: '🎫 TICKETS', access: 'hidden', channels: [] },
  { key: 'catOrders', name: '📦 BESTELLUNGEN', access: 'hidden', channels: [] },
  { key: 'catTeam', name: '🔒 TEAM', access: 'team', channels: [
    { key: 'teamchat', name: '💬┇team-chat', write: true },
    { key: 'modlog', name: '🛡️┇mod-log', write: false },
    { key: 'ticketlog', name: '📁┇ticket-log', write: false },
    { key: 'teamvoice', name: '🔊 Team', voice: true },
  ] },
];

// settings copied from the old main server (no IDs – those belong to the old server)
const COPY_CONFIG = ['name', 'color', 'rulesText', 'welcomeText', 'captcha', 'ticketTypes', 'ticketAutoClose', 'welcomeCard', 'paymentInfo', 'currency', 'automod'];

function overwrites(guild, access, write, voice, R) {
  const use = voice ? B.VIEW | B.CONNECT | B.SPEAK : B.VIEW | B.HISTORY | (write ? B.SEND | B.REACT | B.THREADS : 0n);
  const readOnly = write ? 0n : B.SEND | B.THREADS;
  const team = [R.mod, R.kaiser].filter(Boolean).map((r) => ({ id: r.id, allow: use | B.SEND, type: 0 }));
  if (access === 'public') return [{ id: guild.id, allow: B.VIEW | B.HISTORY, deny: readOnly, type: 0 }, ...team];
  if (access === 'members') return [{ id: guild.id, deny: B.VIEW, type: 0 }, { id: R.mitglied.id, allow: use, deny: readOnly, type: 0 }, ...team];
  if (access === 'team') return [{ id: guild.id, deny: B.VIEW, type: 0 }, ...team];
  return [{ id: guild.id, deny: B.VIEW, type: 0 }]; // hidden: the bot adds the right people per ticket
}

async function rebuild(guild, ctx) {
  if (guild.id !== TARGET) return null;
  const g = ctx.store.guild(guild.id);
  const st = (g.rebuild ||= { version: VERSION, roles: {}, channels: {}, done: false });
  if (st.done) return null;
  const report = [];
  const save = () => ctx.store.save();
  console.log(`🏗️ Neuaufbau von ${guild.name} startet`);
  await guild.roles.fetch().catch(() => {});
  await guild.channels.fetch().catch(() => {});

  // 1. roles
  const R = {};
  for (const def of ROLES) {
    let role = st.roles[def.key] && guild.roles.cache.get(st.roles[def.key]);
    if (!role) {
      role = await guild.roles.create({ name: def.name, colors: { primaryColor: def.color }, color: def.color, hoist: def.hoist, permissions: def.permissions, reason: 'XVY-Bot: Server neu aufgebaut' })
        .catch((e) => { report.push(`⚠️ Rolle ${def.name}: ${e.message}`); return null; });
      if (role) { st.roles[def.key] = role.id; save(); report.push(`➕ Rolle ${def.name}`); }
    }
    R[def.key] = role;
  }
  if (!R.mitglied || !R.mod) throw new Error(`Rollen fehlen: ${report.join(' · ')}`);
  const owner = await guild.members.fetch(guild.ownerId).catch(() => null);
  if (owner && R.kaiser && !owner.roles.cache.has(R.kaiser.id)) await owner.roles.add(R.kaiser).catch((e) => report.push(`⚠️ KAISER an Owner: ${e.message}`));

  // 2. channels
  const C = {};
  for (const cat of LAYOUT) {
    let parent = st.channels[cat.key] && guild.channels.cache.get(st.channels[cat.key]);
    if (!parent) {
      parent = await guild.channels.create({ name: cat.name, type: 4, permissionOverwrites: overwrites(guild, cat.access, false, false, R), reason: 'XVY-Bot: Server neu aufgebaut' });
      st.channels[cat.key] = parent.id; save();
    }
    C[cat.key] = parent;
    for (const def of cat.channels) {
      let ch = st.channels[def.key] && guild.channels.cache.get(st.channels[def.key]);
      if (!ch) {
        ch = await guild.channels.create({ name: def.name, type: def.voice ? 2 : 0, parent: parent.id, permissionOverwrites: overwrites(guild, cat.access, def.write, def.voice, R), reason: 'XVY-Bot: Server neu aufgebaut' });
        st.channels[def.key] = ch.id; save();
      }
      C[def.key] = ch;
    }
  }
  report.push(`➕ ${Object.keys(C).length} Kanäle und Kategorien`);

  // 3. community settings point at old channels → move them first, or Discord refuses to delete those
  if (guild.edit) {
    const patch = {};
    if (guild.rulesChannelId) patch.rulesChannel = C.regeln.id;
    if (guild.publicUpdatesChannelId) patch.publicUpdatesChannel = C.modlog.id;
    if (guild.safetyAlertsChannelId) patch.safetyAlertsChannel = C.modlog.id;
    if (guild.systemChannelId) patch.systemChannel = null; // the bot welcomes itself
    if (guild.afkChannelId) patch.afkChannel = null;
    if (Object.keys(patch).length) await guild.edit({ ...patch, reason: 'XVY-Bot: Server neu aufgebaut' }).catch((e) => report.push(`⚠️ Community-Kanäle: ${e.message}`));
  }

  // 4. remove every old channel (children first, then categories)
  const keep = new Set(Object.values(st.channels));
  const old = [...guild.channels.cache.values()].filter((c) => !keep.has(c.id) && !c.isThread?.());
  let deleted = 0;
  for (const ch of [...old.filter((c) => c.type !== 4), ...old.filter((c) => c.type === 4)]) {
    await ch.delete('XVY-Bot: Server neu aufgebaut').then(() => { deleted++; }).catch((e) => report.push(`⚠️ Kanal ${ch.name}: ${e.message}`));
  }
  report.push(`🗑️ ${deleted} alte Kanäle gelöscht`);

  // 5. remove every old role the bot may delete (not @everyone, not bot/booster roles, not above the bot)
  const mine = new Set(Object.values(st.roles));
  const top = guild.members.me?.roles?.highest?.position ?? 0;
  let rolesDeleted = 0;
  for (const role of [...guild.roles.cache.values()]) {
    if (role.id === guild.id || role.managed || mine.has(role.id) || role.position >= top) continue;
    await role.delete('XVY-Bot: Server neu aufgebaut').then(() => { rolesDeleted++; }).catch((e) => report.push(`⚠️ Rolle ${role.name}: ${e.message}`));
  }
  report.push(`🗑️ ${rolesDeleted} alte Rollen gelöscht`);

  // 6. settings: copy from the old main server, then point everything at the new channels and roles
  const src = ctx.store.data?.guilds?.[SOURCE];
  if (src) {
    for (const k of COPY_CONFIG) if (src.config?.[k] !== undefined) g.config[k] = JSON.parse(JSON.stringify(src.config[k]));
    if (!Object.keys(g.products).length) { g.products = JSON.parse(JSON.stringify(src.products || {})); g.productCounter = src.productCounter || 0; }
    if (!Object.keys(g.discounts).length) g.discounts = Object.fromEntries(Object.entries(src.discounts || {}).map(([code, d]) => [code, { ...d, uses: 0, usedBy: [] }]));
    report.push(`📋 Einstellungen und ${Object.keys(g.products).length} Produkte vom alten Server übernommen`);
  }
  Object.assign(g.config, {
    staffRoleIds: [R.kaiser, R.mod].filter(Boolean).map((r) => r.id),
    memberRoleId: R.mitglied.id,
    customerRoleId: R.kunde?.id ?? null,
    giveawayRoleId: R.giveaway?.id ?? null,
    welcomeChannelId: C.willkommen.id,
    verifyChannelId: C.regeln.id,
    shopChannelId: C.shop.id,
    supportChannelId: C.support.id,
    feedbackChannelId: C.bewertungen.id,
    giveawayChannelId: C.giveaways.id,
    memberListChannelId: C.mitglieder.id,
    memberListRoleIds: [R.kaiser, R.mod, R.kunde].filter(Boolean).map((r) => r.id),
    ticketCategoryId: C.catTickets.id,
    orderCategoryId: C.catOrders.id,
    modLogChannelId: C.modlog.id,
    ticketLogChannelId: C.ticketlog.id,
    rolesChannelId: null,
  });
  g.panels = {};
  st.done = true;
  save();

  // 7. panels and a report for the team
  const lines = await postAll(guild, g, ctx).catch((e) => [`❌ Panels: ${e.message}`]);
  save();
  await ctx.log(guild, { title: '🏗️ Server neu aufgebaut', description: [...report, '', ...lines].join('\n').slice(0, 4000), color: 0xc9a227 });
  console.log(`🏗️ Neuaufbau fertig:\n${[...report, ...lines].join('\n')}`);
  return { report, lines };
}

// ---- step 2: the roles of the old main server ----------------------------------------------------------------
// Every own role of the old server is created here (same name, colour, rights, order) and given to everyone who
// is on both servers. The bot's own placeholder roles from step 1 are replaced by their old-server counterparts
// (channel rights carried over, members moved), and the settings point at the old-server roles.
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const flags = (bits) => new PermissionsBitField(bits ?? 0n).toArray();
const overwritesOf = (ch) => (ch.permissionOverwrites?.cache ? [...ch.permissionOverwrites.cache.values()] : ch.overwrites || []);

async function syncRoles(guild, ctx) {
  if (guild.id !== TARGET) return null;
  const g = ctx.store.guild(guild.id);
  if (!g.rebuild?.done) return null;
  const st = (g.roleSync ||= { map: {}, done: false });
  if (st.done) return null;
  const source = ctx.client.guilds.cache.get(SOURCE);
  if (!source) { console.error('❌ Rollen-Übernahme: alter Server nicht erreichbar'); return null; }
  const src = ctx.store.guild(SOURCE);
  const report = [];
  const save = () => ctx.store.save();
  console.log(`🎭 Rollen-Übernahme ${source.name} → ${guild.name} startet`);
  await source.roles.fetch?.().catch(() => {});
  await guild.roles.fetch?.().catch(() => {});
  await source.members.fetch?.().catch(() => {});
  await guild.members.fetch?.().catch(() => {});

  // 1. create the old roles, highest first (a new role starts at the bottom, so the order ends up the same)
  const old = [...source.roles.cache.values()].filter((r) => r.id !== source.id && !r.managed).sort((a, b) => b.position - a.position);
  let created = 0;
  for (const r of old) {
    let role = st.map[r.id] && guild.roles.cache.get(st.map[r.id]);
    role ||= guild.roles.cache.find((x) => !x.managed && sameName(x.name, r.name));
    if (!role) {
      role = await guild.roles.create({ name: r.name, colors: { primaryColor: r.color || 0 }, color: r.color || 0, hoist: r.hoist, mentionable: r.mentionable, permissions: r.permissions?.bitfield ?? r.permissions ?? 0n, reason: `XVY-Bot: Rolle von ${source.name} übernommen` })
        .catch((e) => { report.push(`⚠️ Rolle ${r.name}: ${e.message}`); return null; });
      if (role) created++;
    }
    if (role) { st.map[r.id] = role.id; save(); }
  }
  report.push(`➕ ${created} Rollen vom alten Server angelegt`);
  const to = (oldId) => (oldId && st.map[oldId] ? guild.roles.cache.get(st.map[oldId]) : null);

  // 2. the bot's placeholder roles → their counterparts on the old server
  const R = Object.fromEntries(Object.entries(g.rebuild.roles).map(([k, id]) => [k, guild.roles.cache.get(id)]));
  const byName = (part) => old.find((r) => r.name.toUpperCase().includes(part));
  const replace = {
    mitglied: to(src.config.memberRoleId),
    mod: to(byName('MOD')?.id),
    kaiser: to(byName('KAISER')?.id),
    kunde: to(src.config.customerRoleId),
    giveaway: to(src.config.giveawayRoleId) || to(old.find((r) => sameName(r.name, 'giveaway perms'))?.id),
  };
  for (const [key, target] of Object.entries(replace)) {
    const mine = R[key];
    if (!mine || !target || mine.id === target.id) continue;
    // channel rights: the same overwrite for the old-server role
    for (const ch of guild.channels.cache.values()) {
      const ow = overwritesOf(ch).find((o) => o.id === mine.id);
      if (!ow) continue;
      const opts = Object.fromEntries([...flags(ow.allow).map((f) => [f, true]), ...flags(ow.deny).map((f) => [f, false])]);
      await ch.permissionOverwrites.edit(target, opts, { type: 0, reason: 'XVY-Bot: Rolle vom alten Server' }).catch((e) => report.push(`⚠️ Rechte ${ch.name}: ${e.message}`));
    }
    // members: whoever has the placeholder gets the real role
    for (const m of guild.members.cache.filter((x) => x.roles.cache.has(mine.id)).values()) await m.roles.add(target).catch(() => {});
    await mine.delete('XVY-Bot: durch Rolle vom alten Server ersetzt').then(() => report.push(`🔁 ${mine.name} → ${target.name}`)).catch((e) => report.push(`⚠️ ${mine.name}: ${e.message}`));
    g.rebuild.roles[key] = target.id;
    save();
  }

  // 3. give everyone on both servers their old roles
  let given = 0;
  let people = 0;
  for (const m of guild.members.cache.values()) {
    if (m.user?.bot) continue;
    const before = source.members.cache.get(m.id);
    if (!before) continue;
    const add = [...before.roles.cache.values()].map((r) => to(r.id)).filter((r) => r && !m.roles.cache.has(r.id));
    if (!add.length) continue;
    people++;
    for (const r of add) await m.roles.add(r, 'XVY-Bot: Rolle vom alten Server').then(() => { given++; }).catch(() => {});
  }
  report.push(`👥 ${given} Rollen an ${people} Mitglieder vergeben (wer auf beiden Servern ist)`);

  // 4. settings point at the old-server roles
  const ids = (list) => (list || []).map((id) => st.map[id]).filter((id) => id && guild.roles.cache.get(id));
  const c = g.config;
  const staff = [...new Set([...ids(src.config.staffRoleIds), replace.kaiser?.id, replace.mod?.id, R.kaiser?.id, R.mod?.id].filter((id) => id && guild.roles.cache.get(id)))];
  if (staff.length) c.staffRoleIds = staff;
  c.memberRoleId = (replace.mitglied || R.mitglied)?.id ?? c.memberRoleId;
  c.customerRoleId = (replace.kunde || R.kunde)?.id ?? c.customerRoleId;
  c.giveawayRoleId = (replace.giveaway || R.giveaway)?.id ?? c.giveawayRoleId;
  const list = ids(src.config.memberListRoleIds);
  if (list.length) c.memberListRoleIds = list;
  st.done = true;
  save();

  // panels mention roles (verification) – post them again
  const lines = await postAll(guild, g, ctx).catch((e) => [`❌ Panels: ${e.message}`]);
  save();
  await ctx.log(guild, { title: '🎭 Rollen vom alten Server übernommen', description: [...report, '', ...lines].join('\n').slice(0, 4000), color: 0xc9a227 });
  console.log(`🎭 Rollen-Übernahme fertig:\n${report.join('\n')}`);

  // what the old server's channels look like, for the next step
  const chs = [...source.channels.cache.values()].sort((x, y) => (x.rawPosition ?? 0) - (y.rawPosition ?? 0));
  const line = (x) => `${x.type === 4 ? '📂' : x.type === 2 ? '🔊' : '#'} ${x.name} (${x.id})`;
  const out = chs.filter((x) => !x.parentId && x.type !== 4).map(line);
  for (const cat of chs.filter((x) => x.type === 4)) out.push(line(cat), ...chs.filter((x) => x.parentId === cat.id).map((x) => '   ' + line(x)));
  console.log(`🗺️ Kanäle von ${source.name}:\n${out.join('\n')}`);
  return { report };
}

// ---- step 3: the channels of the old main server ------------------------------------------------------------
// Categories and channels are created like on the old server (same names, order, topics and rights – with the
// copied roles), the bot's settings point at the new channels, open tickets move into the new ticket category,
// the archive stays, and the bot's own channels from step 1 are removed.
const PERM_CH_TYPES = new Set([0, 2, 4, 5, 13, 15]);
const bitsOf = (v) => new PermissionsBitField(v ?? 0n).bitfield;
const CH_KEYS = ['welcomeChannelId', 'verifyChannelId', 'shopChannelId', 'supportChannelId', 'modLogChannelId', 'ticketLogChannelId', 'ticketCategoryId', 'orderCategoryId', 'giveawayChannelId', 'feedbackChannelId', 'memberListChannelId', 'rolesChannelId'];

async function mirrorChannels(guild, ctx) {
  if (guild.id !== TARGET) return null;
  const g = ctx.store.guild(guild.id);
  if (!g.rebuild?.done || !g.roleSync?.done) return null;
  const st = (g.mirror ||= { map: {}, done: false });
  if (st.done) return null;
  const source = ctx.client.guilds.cache.get(SOURCE);
  if (!source) { console.error('❌ Kanal-Übernahme: alter Server nicht erreichbar'); return null; }
  const src = ctx.store.guild(SOURCE);
  const report = [];
  const save = () => ctx.store.save();
  console.log(`🧱 Kanal-Übernahme ${source.name} → ${guild.name} startet`);
  await source.channels.fetch?.().catch(() => {});
  await guild.channels.fetch?.().catch(() => {});
  await guild.members.fetch?.().catch(() => {});

  // tickets and orders of the old server are not copied
  const skip = new Set([...Object.keys(src.tickets || {}), ...Object.keys(src.archived || {}), ...Object.values(src.orders || {}).map((o) => o.channelId)]);
  const all = [...source.channels.cache.values()].filter((c) => PERM_CH_TYPES.has(c.type) && !skip.has(c.id) && !c.isThread?.());
  const pos = (c) => c.rawPosition ?? c.position ?? 0;
  const cats = all.filter((c) => c.type === 4).sort((a, b) => pos(a) - pos(b));
  const loose = all.filter((c) => c.type !== 4 && !c.parentId).sort((a, b) => pos(a) - pos(b));
  const order = [...loose];
  for (const cat of cats) order.push(cat, ...all.filter((c) => c.parentId === cat.id && c.type !== 4).sort((a, b) => (a.type === 2) - (b.type === 2) || pos(a) - pos(b)));

  // rights: roles via the role map, @everyone, members who are here; the bot's extra team roles like the old team
  const roleMap = { ...(g.roleSync.map || {}), [source.id]: guild.id };
  const srcStaff = new Set(src.config.staffRoleIds || []);
  const mapped = new Set(Object.values(roleMap));
  const extraTeam = (g.config.staffRoleIds || []).filter((id) => !mapped.has(id) && guild.roles.cache.get(id));
  const rights = (ch) => {
    const out = [];
    let team = null;
    for (const ow of overwritesOf(ch)) {
      const allow = bitsOf(ow.allow), deny = bitsOf(ow.deny);
      if (ow.type === 0) {
        const id = roleMap[ow.id];
        if (id && guild.roles.cache.get(id)) out.push({ id, type: 0, allow, deny });
        if (srcStaff.has(ow.id) && !team) team = { allow, deny };
      } else if (ow.type === 1 && ow.id !== source.members.me?.id && guild.members.cache.get(ow.id)) out.push({ id: ow.id, type: 1, allow, deny });
    }
    if (team) for (const id of extraTeam) out.push({ id, type: 0, ...team });
    return out;
  };

  let created = 0;
  for (const c of order) {
    if (st.map[c.id] && guild.channels.cache.get(st.map[c.id])) continue;
    const parent = c.parentId ? st.map[c.parentId] : null;
    const base = { name: c.name, parent: parent || undefined, permissionOverwrites: rights(c), reason: `XVY-Bot: Kanal von ${source.name} übernommen` };
    if (c.type === 0 || c.type === 5 || c.type === 15) Object.assign(base, { topic: c.topic || undefined, nsfw: !!c.nsfw, rateLimitPerUser: c.rateLimitPerUser || 0 });
    if (c.type === 2 || c.type === 13) Object.assign(base, { userLimit: c.userLimit || 0 });
    let ch = await guild.channels.create({ ...base, type: c.type }).catch((e) => (c.type === 5 || c.type === 15 || c.type === 13 ? null : (report.push(`⚠️ ${c.name}: ${e.message}`), null)));
    // announcement / forum / stage need Community – fall back to a normal text or voice channel
    if (!ch && (c.type === 5 || c.type === 15)) ch = await guild.channels.create({ ...base, type: 0 }).catch((e) => { report.push(`⚠️ ${c.name}: ${e.message}`); return null; });
    if (!ch && c.type === 13) ch = await guild.channels.create({ ...base, type: 2 }).catch((e) => { report.push(`⚠️ ${c.name}: ${e.message}`); return null; });
    if (ch) { st.map[c.id] = ch.id; created++; save(); }
  }
  report.push(`➕ ${created} Kanäle und Kategorien vom alten Server angelegt`);
  const to = (oldId) => (oldId && st.map[oldId] && guild.channels.cache.get(st.map[oldId]) ? st.map[oldId] : null);

  // settings → new channels (only where the old server had one)
  const c = g.config;
  for (const key of CH_KEYS) { const id = to(src.config[key]); if (id) c[key] = id; }
  report.push(`⚙️ Bot-Kanäle: ${CH_KEYS.filter((k) => c[k] && to(src.config[k]) === c[k]).length} umgestellt`);

  // community channels may point at channels that are removed below
  if (guild.edit) {
    const patch = {};
    if (guild.rulesChannelId) patch.rulesChannel = to(source.rulesChannelId) || c.verifyChannelId;
    if (guild.publicUpdatesChannelId) patch.publicUpdatesChannel = to(source.publicUpdatesChannelId) || c.modLogChannelId;
    if (guild.safetyAlertsChannelId) patch.safetyAlertsChannel = to(source.safetyAlertsChannelId) || c.modLogChannelId;
    if (Object.keys(patch).length) await guild.edit({ ...patch, reason: 'XVY-Bot: Kanäle übernommen' }).catch((e) => report.push(`⚠️ Community-Kanäle: ${e.message}`));
  }

  // open tickets and orders → new categories
  let moved = 0;
  for (const [id, cat] of [...Object.keys(g.tickets).map((id) => [id, c.ticketCategoryId]), ...Object.values(g.orders).filter((o) => !o.closedAt).map((o) => [o.channelId, c.orderCategoryId])]) {
    const ch = guild.channels.cache.get(id);
    if (ch && cat && ch.parentId !== cat) await ch.setParent(cat, { lockPermissions: false, reason: 'XVY-Bot: neue Kategorie' }).then(() => { moved++; }).catch(() => {});
  }
  if (moved) report.push(`🎫 ${moved} offene Tickets/Bestellungen verschoben`);

  // the bot's channels from step 1 go (archive, tickets and everything else stays)
  const keepIds = new Set([...Object.keys(g.tickets), ...Object.keys(g.archived), ...Object.values(g.orders).map((o) => o.channelId), c.closedCategoryId, ...Object.values(st.map)]);
  const mine = Object.values(g.rebuild.channels).map((id) => guild.channels.cache.get(id)).filter((ch) => ch && !keepIds.has(ch.id));
  let deleted = 0;
  for (const ch of [...mine.filter((x) => x.type !== 4), ...mine.filter((x) => x.type === 4)]) {
    if (ch.type === 4 && guild.channels.cache.some((x) => x.parentId === ch.id)) { report.push(`⚠️ Kategorie ${ch.name} nicht leer – bleibt`); continue; }
    await ch.delete('XVY-Bot: durch Kanäle vom alten Server ersetzt').then(() => { deleted++; }).catch((e) => report.push(`⚠️ ${ch.name}: ${e.message}`));
  }
  report.push(`🗑️ ${deleted} Kanäle der bisherigen Struktur gelöscht`);

  g.panels = {};
  g.ticketPanelVersion = 2;
  st.done = true;
  save();
  const lines = await postAll(guild, g, ctx).catch((e) => [`❌ Panels: ${e.message}`]);
  save();
  await ctx.log(guild, { title: '🧱 Kanäle vom alten Server übernommen', description: [...report, '', ...lines].join('\n').slice(0, 4000), color: 0xc9a227 });
  console.log(`🧱 Kanal-Übernahme fertig:\n${[...report, ...lines].join('\n')}`);
  return { report, lines };
}

module.exports = { rebuild, syncRoles, mirrorChannels, TARGET, SOURCE, LAYOUT, ROLES };
