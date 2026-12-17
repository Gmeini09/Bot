'use strict';
// "SP Tool Customer" role: everyone with an active SP Tool licence (checked against the licence server via the
// XVY bridge) has it; when a licence expires, is revoked or the user is banned, the role is taken away.
// Synced on start, every 10 minutes and when someone joins. If the licence server can't be reached nothing is
// removed – a hiccup must never strip every customer.
const { configured } = require('./sptool');

const ROLE_NAME = 'Settings Tool Customer';
const OLD_ROLE_NAME = 'SP Tool Customer'; // renamed in place, members keep it
const findRole = (guild) => guild.roles.cache.find((r) => (r.name === ROLE_NAME || r.name === OLD_ROLE_NAME) && !r.managed);
const ROLE_COLOR = 0xdfe7f7; // ice white like the XV¥ logo
const EVERY = 10 * 60_000;
const PLANS = { free: 'Free', premium: 'Premium', creator: 'Creator', developer: 'Developer' };

const baseUrl = () => (process.env.SPTOOL_BRIDGE_URL || 'https://bot-production-d58c.up.railway.app').replace(/\/+$/, '');
let cache = { at: 0, data: null };

/** All licences from the licence server ({ licenses: [{ id, plan, expiresAt, keyDays, active, state, ... }] }). */
async function fetchLicenses(maxAgeMs = 30_000) {
  if (cache.data && Date.now() - cache.at < maxAgeMs) return cache.data;
  const res = await fetch(`${baseUrl()}/api/xvy/licenses`, { headers: { 'x-xvy-secret': process.env.XVY_BRIDGE_SECRET || '' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Lizenzserver: HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data?.licenses)) throw new Error('Lizenzserver: unerwartete Antwort');
  cache = { at: Date.now(), data };
  return data;
}

const term = (l) => (l.expiresAt == null ? 'Lebenslang' : `bis <t:${Math.floor(l.expiresAt / 1000)}:d>`);
const keyLen = (l) => (l.viaKey ? (l.keyDays == null ? 'Key: lebenslang' : `Key: ${l.keyDays} Tag${l.keyDays === 1 ? '' : 'e'}`) : 'vom Admin');
const describe = (l) => `${PLANS[l.plan] ?? l.plan} · ${keyLen(l)} · ${term(l)}`;
const WHY = { expired: 'Lizenz abgelaufen', revoked: 'Lizenz entzogen', banned: 'für SP Tool gesperrt' };

async function ensureRole(guild) {
  await guild.roles.fetch?.().catch(() => {});
  const found = findRole(guild);
  if (found) {
    if (found.name === OLD_ROLE_NAME) await found.setName?.(ROLE_NAME, 'Settings Tool: neuer Name').catch(() => {});
    return found;
  }
  return guild.roles.create({ name: ROLE_NAME, colors: { primaryColor: ROLE_COLOR }, color: ROLE_COLOR, hoist: true, mentionable: false, permissions: 0n, reason: 'XVY-Bot: SP Tool Kunden' });
}

/** Gives / takes the role on one server. Returns { added, removed } (lists of lines for the log). */
async function syncGuild(guild, ctx, data) {
  const role = await ensureRole(guild);
  const top = guild.members.me?.roles?.highest?.position ?? 0;
  if (role.position >= top) { console.error(`❌ ${ROLE_NAME} auf ${guild.name} steht über der Bot-Rolle – kann sie nicht vergeben.`); return { added: [], removed: [] }; }
  await guild.members.fetch?.().catch(() => {});
  const byId = new Map(data.licenses.map((l) => [l.id, l]));
  const added = [];
  const removed = [];
  for (const m of guild.members.cache.values()) {
    if (m.user?.bot) continue;
    const l = byId.get(m.id);
    const has = m.roles.cache.has(role.id);
    if (l?.active && !has) {
      await m.roles.add(role, `Settings Tool Lizenz aktiv (${describe(l).replace(/<t:\d+:d>/, '…')})`).then(() => added.push(`➕ <@${m.id}> – ${describe(l)}`)).catch(() => {});
    } else if (!l?.active && has) {
      const why = l ? WHY[l.state] || 'Lizenz nicht aktiv' : 'keine Lizenz';
      await m.roles.remove(role, `SP Tool: ${why}`).then(() => removed.push(`➖ <@${m.id}> – ${why}`)).catch(() => {});
      if (l && l.state === 'expired') {
        await Promise.resolve().then(() => m.user.send({ embeds: [{ color: 0xe74c3c, title: '⏰ Deine Settings Tool Lizenz ist abgelaufen', description: `Deine Lizenz (${PLANS[l.plan] ?? l.plan}) ist abgelaufen, deshalb wurde dir die Rolle **${ROLE_NAME}** auf **${guild.name}** entfernt.\n\nFür eine neue Lizenz öffne einfach ein Ticket.`, footer: { text: 'XVY SP Tool · XV¥ Kaiserreich' } }] })).catch(() => {});
      }
    }
  }
  if (added.length || removed.length) {
    await ctx.log(guild, { title: `🎧 ${ROLE_NAME}`, description: [...added, ...removed].join('\n').slice(0, 4000), color: ROLE_COLOR });
  }
  return { added, removed };
}

async function syncAll(ctx) {
  if (!configured()) return null;
  let data;
  try { data = await fetchLicenses(0); } catch (e) { console.error(`❌ ${ROLE_NAME}: ${e.message} – diesmal nichts geändert`); return null; }
  const out = [];
  for (const guild of ctx.client.guilds.cache.values()) {
    const r = await syncGuild(guild, ctx, data).catch((e) => { console.error(`❌ ${ROLE_NAME} auf ${guild.name}:`, e?.message || e); return null; });
    if (r) out.push({ guild: guild.name, ...r });
  }
  const active = data.licenses.filter((l) => l.active).length;
  console.log(`🎧 ${ROLE_NAME}: ${active} aktive Lizenzen · ${out.map((o) => `${o.guild} +${o.added.length}/−${o.removed.length}`).join(' · ')}`);
  return out;
}

/** Licences ↔ members of one server: who has a licence, who is here, who has the role. */
async function compare(guild, data) {
  await guild.members.fetch?.().catch(() => {});
  const role = findRole(guild);
  const has = (m) => !!role && m.roles.cache.has(role.id);
  const out = { withRole: [], missingRole: [], notHere: [], inactiveHere: [], inactiveGone: [], roleNoLicence: [] };
  const seen = new Set();
  for (const l of data.licenses) {
    seen.add(l.id);
    const m = guild.members.cache.get(l.id);
    if (l.active) (m ? (has(m) ? out.withRole : out.missingRole) : out.notHere).push({ l, m });
    else (m ? out.inactiveHere : out.inactiveGone).push({ l, m });
  }
  for (const m of guild.members.cache.values()) if (!m.user?.bot && has(m) && !seen.has(m.id)) out.roleNoLicence.push({ l: null, m });
  return out;
}
const nameOf = ({ l, m }) => m?.user?.username ?? l?.name ?? l?.id ?? m?.id;
function compareLines(c, mention = true) {
  const who = (x) => (mention ? `<@${x.l?.id ?? x.m?.id}>` : nameOf(x));
  const sec = (title, list, fmt) => (list.length ? [`**${title} (${list.length})**`, ...list.slice(0, 25).map(fmt), ...(list.length > 25 ? [`… und ${list.length - 25} weitere`] : [])] : []);
  const st = { expired: 'abgelaufen', revoked: 'entzogen', banned: 'gesperrt' };
  return [
    ...sec('✅ Lizenz aktiv · auf dem Server · hat die Rolle', c.withRole, (x) => `${who(x)} – ${describe(x.l)}`),
    ...sec('🟡 Lizenz aktiv · auf dem Server · Rolle fehlt noch', c.missingRole, (x) => `${who(x)} – ${describe(x.l)}`),
    ...sec('📭 Lizenz aktiv · NICHT auf dem Server', c.notHere, (x) => `${who(x)}${x.l.name ? ` (${x.l.name})` : ''} – ${describe(x.l)}`),
    ...sec('⏰ Lizenz nicht mehr aktiv · noch auf dem Server', c.inactiveHere, (x) => `${who(x)} – ${st[x.l.state] ?? x.l.state}${x.l.expiresAt ? ` seit <t:${Math.floor(x.l.expiresAt / 1000)}:d>` : ''}`),
    ...sec('🚫 Rolle ohne Lizenz', c.roleNoLicence, (x) => `${who(x)}`),
    ...(c.inactiveGone.length ? [`-# Außerdem ${c.inactiveGone.length} abgelaufene/entzogene Lizenz(en) von Leuten, die nicht auf dem Server sind.`] : []),
  ];
}

/** New member: role right away if they have a licence. */
async function onJoin(member, ctx) {
  if (!configured() || member.user?.bot) return;
  try {
    const data = await fetchLicenses();
    const l = data.licenses.find((x) => x.id === member.id);
    if (!l?.active) return;
    const role = await ensureRole(member.guild);
    await member.roles.add(role, 'Settings Tool Lizenz aktiv');
    await ctx.log(member.guild, { title: `🎧 ${ROLE_NAME}`, description: `➕ <@${member.id}> – ${describe(l)} (beim Beitritt)`, color: ROLE_COLOR });
  } catch (e) { console.error(`❌ ${ROLE_NAME} beim Beitritt:`, e?.message || e); }
}

async function logCompare(ctx) {
  const data = await fetchLicenses();
  for (const guild of ctx.client.guilds.cache.values()) {
    const c = await compare(guild, data);
    console.log(`📊 Vergleich Lizenzen ↔ ${guild.name} (${guild.id}):\n${compareLines(c, false).join('\n').replace(/<t:(\d+):d>/g, (_, t) => new Date(Number(t) * 1000).toISOString().slice(0, 10))}`);
  }
}

function start(ctx) {
  setTimeout(() => syncAll(ctx).then(() => logCompare(ctx)).catch(() => {}), 20_000).unref?.();
  setInterval(() => syncAll(ctx).catch(() => {}), EVERY).unref?.();
}

module.exports = { compare, compareLines, _resetCache: () => { cache = { at: 0, data: null }; }, start, syncAll, syncGuild, onJoin, fetchLicenses, describe, ROLE_NAME, PLANS };
