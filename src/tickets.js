'use strict';
// Ticket system: panel with a type menu → modal with the type's own questions → private channel; claim,
// add/remove members, close → HTML transcript (log + DM), channel moves to the archive (reopen or delete),
// the creator rates the support by DM. Applications (Bewerbung) are only seen by the leadership roles.
const { embed, button, row, select, modal, ok, fail, BTN } = require('./ui');
const { slug, pad } = require('./logic');
const { F, TEXT } = require('./setup');
const { htmlTranscript } = require('./transcript-html');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MANAGE_GUILD = 1n << 5n;

// ── questions per ticket type (a type in /config can bring its own `questions`)
const DEFAULT_QUESTIONS = {
  support: [{ id: 'topic', label: 'Worum geht es?', style: 'long', max: 1000, placeholder: 'Beschreib dein Anliegen kurz' }],
  bestellung: [
    { id: 'produkt', label: 'Um welches Produkt geht es?', max: 100, placeholder: 'z. B. XV¥ Tweaks' },
    { id: 'bestellnr', label: 'Bestellnummer (falls vorhanden)', max: 20, required: false, placeholder: 'z. B. #0012' },
    { id: 'topic', label: 'Was ist deine Frage?', style: 'long', max: 1000 },
  ],
  bewerbung: [], // no form – the template below is posted in the ticket instead
  report: [
    { id: 'wer', label: 'Wen meldest du? (Name oder ID)', max: 100 },
    { id: 'topic', label: 'Was ist passiert?', style: 'long', max: 1000 },
    { id: 'beweise', label: 'Beweise (Links zu Bildern/Clips)', style: 'long', max: 1000, required: false, placeholder: 'Bilder kannst du auch direkt im Ticket hochladen' },
  ],
};
// types without questions: the ticket opens at once and this template is posted for the member to fill in
const DEFAULT_TEMPLATES = {
  bewerbung: [
    'Name: ',
    'Alter: ',
    'Wie lange spielst du schon FiveM bzw. Headshot: ',
    'Warum XVY: ',
    '2 Stärken: ',
    'Bist du aktuell in einer anderen Community?: ',
    'Auf welchem Server spielst du aktuell: ',
    'Von wem wurdest du empfohlen: ',
    'Clips (YT-Video): ',
  ].join('\n'),
};
const templateOf = (type) => (typeof type?.template === 'string' && type.template.trim() ? type.template : DEFAULT_TEMPLATES[type?.id] || null);
const questionsOf = (type) => (Array.isArray(type?.questions) && type.questions.length ? type.questions : DEFAULT_QUESTIONS[type?.id] || DEFAULT_QUESTIONS.support).slice(0, 5);
const isLeadType = (type) => !!type && (type.lead ?? type.id === 'bewerbung');
const typeOf = (g, id) => g.config.ticketTypes.find((t) => t.id === id) || null;

// ── who handles what
const staffIds = (g, guild) => (g.config.staffRoleIds || []).filter((id) => !guild || guild.roles.cache.get(id));
const leadIds = (g, guild) => (g.config.leadRoleIds || []).filter((id) => !guild || guild.roles.cache.get(id));
/** Roles that see a ticket of this type: the leadership for applications (if set), otherwise the team. */
function teamIds(g, guild, typeId) {
  if (isLeadType(typeOf(g, typeId) || { id: typeId })) { const l = leadIds(g, guild); if (l.length) return l; }
  return staffIds(g, guild);
}
const hasAny = (member, ids) => ids.some((id) => member.roles?.cache?.has(id));
const isStaff = (member, g) => !!member && (hasAny(member, staffIds(g)) || hasAny(member, leadIds(g)) || member.permissions?.has?.(MANAGE_GUILD));
/** May this member work on this ticket (claim, close for others, reopen, delete)? */
const canHandle = (member, g, t) => !!member && (member.permissions?.has?.(MANAGE_GUILD) || hasAny(member, teamIds(g, null, t.type)));
const pingFor = (ids) => ({ text: ids.map((id) => `<@&${id}>`).join(' '), roles: ids });
/** Mention text + allowedMentions roles for the team. */
const staffPing = (g, guild) => pingFor(staffIds(g, guild));

/** Leadership roles once per server: roles called KAISER / KRONPRINZ(ESSIN), changeable with /config leitung. */
function ensureLeads(guild, g) {
  if (g.config.leadRolesInit) return false;
  g.config.leadRoleIds = [...guild.roles.cache.values()].filter((r) => !r.managed && /KAISER|KRONPRINZ/i.test(r.name)).map((r) => r.id);
  g.config.leadRolesInit = true;
  return true;
}

function panel(g) {
  const types = g.config.ticketTypes;
  return {
    embeds: [embed(g, {
      title: '🎫 Support & Tickets',
      description: [
        'Du brauchst Hilfe, hast eine Frage oder willst dich bewerben?',
        'Wähle unten aus, worum es geht – nach ein paar kurzen Fragen öffnet sich ein privater Kanal nur für dich und das Team.',
        '',
        ...types.map((t) => `${t.emoji} **${t.label}** – ${t.description}`),
        '',
        '-# Nach dem Schließen bekommst du den Verlauf per DM und kannst den Support bewerten.',
      ].join('\n'),
      timestamp: false,
    })],
    components: [select('ticket:open', 'Ticket öffnen …', types.map((t) => ({ label: t.label, value: t.id, description: t.description, emoji: t.emoji })))],
  };
}

/** Private text channel for one member plus the given roles (used by tickets and orders). */
async function privateChannel(guild, g, parentId, name, userId, topic, roleIds = staffIds(g, guild)) {
  const me = guild.members.me;
  const overwrites = [
    { id: guild.roles.everyone.id, type: 0, deny: [F.VIEW] },
    { id: userId, type: 1, allow: [F.VIEW, F.SEND, F.HISTORY, F.ATTACH, F.EMBED] },
    { id: me.id, type: 1, allow: [F.VIEW, F.SEND, F.HISTORY, F.ATTACH, F.EMBED, F.MANAGE_MESSAGES, F.MANAGE_CHANNELS] },
  ];
  for (const id of roleIds) overwrites.push({ id, type: 0, allow: [F.VIEW, F.SEND, F.HISTORY, F.ATTACH, F.EMBED, F.MANAGE_MESSAGES] });
  const parent = parentId && guild.channels.cache.get(parentId) ? parentId : null;
  return guild.channels.create({ name, type: TEXT, parent, topic: topic?.slice(0, 1024), permissionOverwrites: overwrites, reason: 'XVY-Bot' });
}

const openTicketOf = (g, userId) => Object.entries(g.tickets).find(([, t]) => t.userId === userId);

async function onSelect(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const type = typeOf(g, interaction.values[0]);
  if (!type) return interaction.reply(fail(g, 'Diese Ticket-Art gibt es nicht mehr.'));
  const open = openTicketOf(g, interaction.user.id);
  if (open && interaction.guild.channels.cache.get(open[0])) return interaction.reply(fail(g, `Du hast schon ein offenes Ticket: <#${open[0]}>`));
  if (open) { delete g.tickets[open[0]]; ctx.store.save(); }
  if (!questionsOf(type).length) return createTicket(interaction, ctx, type, []); // no form: open right away
  return interaction.showModal(modal(`ticket:create:${type.id}`, `${type.label}-Ticket`, questionsOf(type)));
}

const answer = (interaction, id) => { try { return (interaction.fields.getTextInputValue(id) || '').trim(); } catch { return ''; } };

async function onCreate(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const typeId = interaction.customId.split(':')[2];
  const type = typeOf(g, typeId) || { id: typeId, label: 'Ticket', emoji: '🎫' };
  const open = openTicketOf(g, interaction.user.id);
  if (open && interaction.guild.channels.cache.get(open[0])) return interaction.reply(fail(g, `Du hast schon ein offenes Ticket: <#${open[0]}>`));
  const answers = questionsOf(type).map((q) => ({ id: q.id, label: q.label, value: answer(interaction, q.id) })).filter((a) => a.value);
  return createTicket(interaction, ctx, type, answers);
}

async function createTicket(interaction, ctx, type, answers) {
  const g = ctx.store.guild(interaction.guildId);
  await interaction.deferReply({ flags: 64 });
  const topic = (answers.find((a) => a.id === 'topic') || answers[0])?.value || '';
  const roles = teamIds(g, interaction.guild, type.id);
  const no = ++g.ticketCounter;
  let ch;
  try {
    ch = await privateChannel(interaction.guild, g, g.config.ticketCategoryId, `${type.id}-${pad(no)}-${slug(interaction.user.username)}`, interaction.user.id, `${type.label} von ${interaction.user.tag} (${interaction.user.id})`, roles);
  } catch (e) {
    return interaction.editReply(fail(g, `Ticket konnte nicht erstellt werden: ${e.message}`));
  }
  const now = Date.now();
  g.tickets[ch.id] = { no, userId: interaction.user.id, type: type.id, topic: topic.slice(0, 1000), openedAt: now, claimedBy: null, lastActivity: now, remindedAt: null, firstResponseAt: null, firstResponder: null };
  ctx.store.save();
  const ping = pingFor(roles);
  const onlyOne = answers.length === 1 && answers[0].id === 'topic';
  await ch.send({
    content: `<@${interaction.user.id}> ${ping.text}`.trim(),
    embeds: [embed(g, {
      title: `${type.emoji} ${type.label} #${pad(no)}`,
      description: `Danke, <@${interaction.user.id}>! Das Team meldet sich so schnell wie möglich.${onlyOne ? `\n\n**Anliegen**\n${topic}` : ''}${isLeadType(type) && leadIds(g, interaction.guild).length ? '\n\n🔒 Diese Bewerbung sieht nur die Leitung.' : ''}`,
      fields: [
        ...(onlyOne ? [] : answers.map((a) => ({ name: a.label, value: a.value }))),
        { name: 'Erstellt von', value: `<@${interaction.user.id}>`, inline: true }, { name: 'Art', value: type.label, inline: true },
      ],
    })],
    components: [row(button('ticket:claim', 'Übernehmen', BTN.primary, '🙋'), button('ticket:close', 'Schließen', BTN.danger, '🔒'))],
    allowedMentions: { users: [interaction.user.id], roles: ping.roles },
  });
  const template = templateOf(type);
  if (template) {
    await ch.send({
      embeds: [embed(g, { title: `📝 ${type.label} – bitte ausfüllen`, description: `Kopiere die Vorlage, füll sie aus und schick sie hier als Nachricht rein:\n\`\`\`\n${template}\n\`\`\``, timestamp: false })],
    }).catch(() => {});
  }
  return interaction.editReply(ok(g, template ? `Dein Ticket ist offen: ${ch} – dort wartet die Vorlage auf dich.` : `Dein Ticket ist offen: ${ch}`));
}

async function onClaim(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const t = g.tickets[interaction.channelId];
  if (!t) return interaction.reply(fail(g, 'Das ist kein offenes Ticket.'));
  if (!canHandle(interaction.member, g, t)) return interaction.reply(fail(g, 'Nur das Team kann Tickets übernehmen.'));
  if (t.claimedBy) return interaction.reply(fail(g, `Bereits übernommen von <@${t.claimedBy}>.`));
  t.claimedBy = interaction.user.id;
  if (!t.firstResponseAt) { t.firstResponseAt = Date.now(); t.firstResponder = interaction.user.id; }
  ctx.store.save();
  return interaction.reply({ embeds: [embed(g, { description: `🙋 <@${interaction.user.id}> kümmert sich um dieses Ticket.`, timestamp: false })] });
}

async function onCloseButton(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const t = g.tickets[interaction.channelId];
  if (!t) return interaction.reply(fail(g, 'Das ist kein offenes Ticket.'));
  if (t.userId !== interaction.user.id && !canHandle(interaction.member, g, t)) return interaction.reply(fail(g, 'Nur der Ersteller oder das Team kann das Ticket schließen.'));
  return interaction.reply({
    embeds: [embed(g, { description: 'Ticket wirklich schließen? Der Verlauf wird gespeichert und per DM verschickt.', timestamp: false })],
    components: [row(button('ticket:close:yes', 'Ja, schließen', BTN.danger, '🔒'), button('ticket:close:no', 'Abbrechen', BTN.secondary))],
    flags: 64,
  });
}

const valuesOf = (c) => [...(c?.values?.() ?? [])];
const nameMap = (c, fn) => Object.fromEntries(valuesOf(c).map((x) => [x.id, fn(x)]));

async function fetchAll(channel, limit = 1000) {
  const out = [];
  let before;
  while (out.length < limit) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    out.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return out.reverse().map((m) => ({
    createdTimestamp: m.createdTimestamp, author: m.author?.tag ?? m.author?.username ?? '?', content: m.content,
    authorId: m.author?.id, authorName: m.member?.displayName ?? m.author?.globalName ?? m.author?.username ?? '?',
    avatar: m.author?.displayAvatarURL?.({ size: 64, extension: 'png' }) ?? null, bot: !!m.author?.bot,
    attachments: valuesOf(m.attachments).map((a) => a.url),
    files: valuesOf(m.attachments).map((a) => ({ url: a.url, name: a.name, type: a.contentType })),
    embeds: m.embeds?.length || 0,
    embedList: (m.embeds || []).map((e) => ({
      title: e.title, description: e.description, color: e.color, author: e.author?.name, footer: e.footer?.text, image: e.image?.url,
      fields: (e.fields || []).map((f) => ({ name: f.name, value: f.value, inline: f.inline })),
    })),
    mentions: {
      users: nameMap(m.mentions?.users, (u) => u.globalName || u.username),
      roles: nameMap(m.mentions?.roles, (r) => r.name),
      channels: nameMap(m.mentions?.channels, (c) => c.name),
    },
  }));
}

const STARS = (n) => '⭐'.repeat(n);
// key = close time (base 36): a reopened ticket closed again gets its own rating
const rateRow = (guildId, channelId, key, disabled = false) => row(...[1, 2, 3, 4, 5].map((n) => button(`trate:${guildId}:${channelId}:${key}:${n}`, String(n), BTN.secondary, '⭐', disabled)));
const fmt = (ms) => new Date(ms).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', dateStyle: 'short', timeStyle: 'short' });

/** HTML transcript of a ticket channel. */
async function transcriptFile(channel, g, t, by, reason) {
  const messages = await fetchAll(channel).catch(() => []);
  const type = typeOf(g, t.type);
  const member = (id) => channel.guild.members.cache.get(id);
  const who = (id) => (id ? member(id)?.displayName ?? member(id)?.user?.username ?? id : '–');
  const html = htmlTranscript({
    guildName: channel.guild.name, channelName: channel.name, icon: channel.guild.iconURL?.({ size: 128, extension: 'png' }), color: g.config.color, messages,
    info: [
      ['Ticket', `#${pad(t.no)} · ${type?.label ?? t.type}`], ['Erstellt von', who(t.userId)], ['Geöffnet', fmt(t.openedAt)], ['Geschlossen', fmt(Date.now())],
      ['Geschlossen von', who(by)], ['Übernommen von', who(t.claimedBy)], ...(reason ? [['Grund', reason]] : []),
    ],
  });
  return { messages, file: () => ({ attachment: Buffer.from(html, 'utf8'), name: `${channel.name.replace(/^closed-/, '')}.html` }) };
}

/** Category for closed tickets; created when missing (only the team sees it). */
async function closedCategory(guild, g) {
  const known = guild.channels.cache.get(g.config.closedCategoryId);
  if (known) return known;
  const roles = [...new Set([...staffIds(g, guild), ...leadIds(g, guild)])];
  const cat = await guild.channels.create({
    name: '🔒 GESCHLOSSEN', type: 4, reason: 'XVY-Bot: Archiv für geschlossene Tickets',
    permissionOverwrites: [{ id: guild.roles.everyone.id, type: 0, deny: [F.VIEW] }, ...roles.map((id) => ({ id, type: 0, allow: [F.VIEW, F.HISTORY] }))],
  });
  g.config.closedCategoryId = cat.id;
  return cat;
}

const overwritesOf = (ch) => (ch.permissionOverwrites?.cache ? valuesOf(ch.permissionOverwrites.cache) : ch.overwrites || []);

/** Moves a closed ticket into the archive: members lose access, team buttons to reopen or delete. */
async function archive(channel, ctx, g, t, by, reason) {
  const guild = channel.guild;
  const cat = await closedCategory(guild, g);
  // Discord: max. 50 channels per category → the oldest archived tickets go first
  const inCat = [...guild.channels.cache.values()].filter((c) => c.parentId === cat.id);
  if (inCat.length >= 50) {
    const oldest = Object.entries(g.archived).filter(([id]) => inCat.some((c) => c.id === id)).sort((a, b) => a[1].closedAt - b[1].closedAt);
    for (const [id] of oldest.slice(0, inCat.length - 49)) { await guild.channels.cache.get(id)?.delete('Archiv voll').catch(() => {}); delete g.archived[id]; }
  }
  for (const ow of overwritesOf(channel)) {
    if (ow.type === 1 && ow.id !== guild.members.me?.id) await channel.permissionOverwrites.delete(ow.id, 'Ticket geschlossen').catch(() => {});
  }
  const name = channel.name;
  await channel.setParent(cat.id, { lockPermissions: false, reason: 'Ticket geschlossen' });
  channel.setName(`closed-${name}`.slice(0, 100)).catch(() => {}); // renames are rate limited – don't wait for it
  g.archived[channel.id] = { ...t, name, closedAt: Date.now(), closedBy: by, reason };
  await channel.send({
    embeds: [embed(g, { title: '🔒 Ticket geschlossen', description: `Geschlossen von <@${by}>${reason ? `\n**Grund:** ${reason}` : ''}\n\nWird <t:${Math.floor((Date.now() + archiveDays(g) * DAY) / 1000)}:R> automatisch gelöscht.`, color: 0x95a5a6 })],
    components: [row(button('ticket:reopen', 'Wieder öffnen', BTN.success, '🔓'), button('ticket:delete', 'Löschen', BTN.danger, '🗑️'))],
  }).catch(() => {});
}
const archiveDays = (g) => g.config.ticketArchiveDays ?? 7;

/** Closes a ticket: transcript to the log and by DM (with rating), channel into the archive. */
async function closeTicket(channel, ctx, by, reason = '') {
  const g = ctx.store.guild(channel.guild.id);
  const t = g.tickets[channel.id];
  if (!t) return false;
  delete g.tickets[channel.id];
  ctx.store.save();
  const { messages, file } = await transcriptFile(channel, g, t, by, reason);
  const type = typeOf(g, t.type);
  const closedAt = Date.now();
  g.ticketHistory.push({
    channelId: channel.id, no: t.no, type: t.type, userId: t.userId, claimedBy: t.claimedBy, closedBy: by, reason,
    openedAt: t.openedAt, closedAt, firstResponseAt: t.firstResponseAt ?? null, firstResponder: t.firstResponder ?? null,
    messages: messages.length, rating: null,
  });
  if (g.ticketHistory.length > 2000) g.ticketHistory.splice(0, g.ticketHistory.length - 2000);
  ctx.store.save();
  const info = embed(g, {
    title: `🔒 Ticket #${pad(t.no)} geschlossen`,
    fields: [
      { name: 'Erstellt von', value: `<@${t.userId}>`, inline: true }, { name: 'Geschlossen von', value: `<@${by}>`, inline: true },
      { name: 'Übernommen von', value: t.claimedBy ? `<@${t.claimedBy}>` : '–', inline: true },
      { name: 'Art', value: type?.label ?? t.type, inline: true }, { name: 'Nachrichten', value: String(messages.length), inline: true },
      { name: 'Dauer', value: duration(Date.now() - t.openedAt), inline: true }, { name: 'Grund', value: reason || '–' },
    ],
  });
  const log = channel.guild.channels.cache.get(g.config.ticketLogChannelId);
  if (log) await log.send({ embeds: [info], files: [file()] }).catch(() => {});
  const user = await channel.client.users.fetch(t.userId).catch(() => null);
  if (user) {
    await user.send({
      embeds: [embed(g, { title: `Dein Ticket bei ${g.config.name} wurde geschlossen`, description: `${reason ? `**Grund:** ${reason}\n\n` : ''}Den ganzen Verlauf findest du in der Datei (im Browser öffnen).\n\n**Wie zufrieden warst du mit dem Support?**` })],
      files: [file()], components: [rateRow(channel.guild.id, channel.id, closedAt.toString(36))],
    }).catch(() => {});
  }
  try {
    await archive(channel, ctx, g, t, by, reason);
  } catch (e) {
    console.error('❌ Ticket nicht archiviert – wird gelöscht:', e.message);
    await channel.send({ embeds: [embed(g, { description: '🔒 Ticket wird in 5 Sekunden gelöscht …', timestamp: false })] }).catch(() => {});
    setTimeout(() => channel.delete('Ticket geschlossen').catch(() => {}), 5000);
  }
  ctx.store.save();
  return true;
}

async function onCloseConfirm(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  if (interaction.customId === 'ticket:close:no') return interaction.update({ embeds: [embed(g, { description: 'Abgebrochen.', timestamp: false })], components: [] });
  await interaction.update({ embeds: [embed(g, { description: '🔒 Wird geschlossen …', timestamp: false })], components: [] });
  await closeTicket(interaction.channel, ctx, interaction.user.id);
}

// ── archive buttons
async function onReopen(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const a = g.archived[interaction.channelId];
  if (!a) return interaction.reply(fail(g, 'Dieses Ticket ist nicht im Archiv.'));
  if (!canHandle(interaction.member, g, a)) return interaction.reply(fail(g, 'Nur das Team kann Tickets wieder öffnen.'));
  const ch = interaction.channel;
  const parent = interaction.guild.channels.cache.get(g.config.ticketCategoryId) ? g.config.ticketCategoryId : null;
  await interaction.update({ components: [] }).catch(() => {});
  await ch.setParent(parent, { lockPermissions: false, reason: 'Ticket wieder geöffnet' }).catch(() => {});
  await ch.permissionOverwrites.edit(a.userId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true }, { type: 1, reason: 'Ticket wieder geöffnet' }).catch(() => {});
  ch.setName(a.name).catch(() => {});
  const { name, closedAt, closedBy, reason, ...t } = a;
  g.tickets[ch.id] = { ...t, lastActivity: Date.now(), remindedAt: null, reopenedAt: Date.now() };
  delete g.archived[ch.id];
  ctx.store.save();
  await ch.send({
    content: `<@${a.userId}>`,
    embeds: [embed(g, { description: `🔓 Ticket wieder geöffnet von <@${interaction.user.id}>.`, color: 0x2ecc71, timestamp: false })],
    components: [row(button('ticket:claim', 'Übernehmen', BTN.primary, '🙋'), button('ticket:close', 'Schließen', BTN.danger, '🔒'))],
    allowedMentions: { users: [a.userId] },
  });
  return true;
}

async function onDelete(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const a = g.archived[interaction.channelId];
  if (!a) return interaction.reply(fail(g, 'Dieses Ticket ist nicht im Archiv.'));
  if (!canHandle(interaction.member, g, a)) return interaction.reply(fail(g, 'Nur das Team kann Tickets löschen.'));
  delete g.archived[interaction.channelId];
  ctx.store.save();
  await interaction.update({ embeds: [embed(g, { description: '🗑️ Wird in 3 Sekunden gelöscht …', timestamp: false })], components: [] });
  setTimeout(() => interaction.channel.delete(`Ticket gelöscht von ${interaction.user.tag}`).catch(() => {}), 3000);
  return true;
}

// ── rating (in the DM, so it works without a server)
function findRated(ctx, interaction) {
  const [, guildId, channelId, key, n] = interaction.customId.split(':');
  const guild = ctx.client.guilds.cache.get(guildId);
  const g = guild ? ctx.store.guild(guildId) : null;
  const entry = g?.ticketHistory.find((e) => e.channelId === channelId && e.closedAt.toString(36) === key) || null;
  return { guild, g, entry, guildId, channelId, key, stars: Math.max(1, Math.min(5, Number(n) || 0)) };
}
const DM_G = { config: { color: 0xe74c3c, name: 'XVY Kaiserreich' } };

async function onRateButton(interaction, ctx) {
  const { g, entry, guildId, channelId, key, stars } = findRated(ctx, interaction);
  if (!entry || entry.userId !== interaction.user.id) return interaction.reply(fail(g || DM_G, 'Diese Bewertung gibt es nicht mehr.'));
  if (entry.rating) return interaction.reply(fail(g, 'Du hast dieses Ticket schon bewertet – danke!'));
  return interaction.showModal(modal(`tratem:${guildId}:${channelId}:${key}:${stars}`, `Bewertung: ${STARS(stars)}`, [
    { id: 'comment', label: 'Dein Kommentar (optional)', style: 'long', required: false, max: 800, placeholder: 'Was war gut? Was können wir besser machen?' },
  ]));
}

async function onRateModal(interaction, ctx) {
  const { guild, g, entry, guildId, channelId, key, stars } = findRated(ctx, interaction);
  if (!entry || entry.userId !== interaction.user.id) return interaction.reply(fail(g || DM_G, 'Diese Bewertung gibt es nicht mehr.'));
  if (entry.rating) return interaction.reply(fail(g, 'Du hast dieses Ticket schon bewertet – danke!'));
  const comment = answer(interaction, 'comment');
  entry.rating = { stars, comment, at: Date.now() };
  ctx.store.save();
  const type = typeOf(g, entry.type);
  const handler = entry.claimedBy || entry.firstResponder;
  const ch = guild.channels.cache.get(g.config.feedbackChannelId);
  if (ch) {
    await ch.send({ embeds: [embed(g, {
      title: `${STARS(stars)} Support-Bewertung`,
      description: comment ? `> ${comment.replace(/\n/g, '\n> ')}` : '*Ohne Kommentar*',
      fields: [{ name: 'Von', value: `<@${entry.userId}>`, inline: true }, { name: 'Ticket', value: `${type?.emoji ?? '🎫'} ${type?.label ?? entry.type} #${pad(entry.no)}`, inline: true }, ...(handler ? [{ name: 'Bearbeitet von', value: `<@${handler}>`, inline: true }] : [])],
      thumbnail: interaction.user.displayAvatarURL?.({ size: 64 }),
    })] }).catch(() => {});
  }
  await ctx.log(guild, { title: `⭐ Ticket-Bewertung #${pad(entry.no)}`, description: `${STARS(stars)} von <@${entry.userId}>${handler ? ` für <@${handler}>` : ''}${comment ? `\n${comment.slice(0, 500)}` : ''}`, color: 0xf1c40f });
  const thanks = { embeds: [embed(g, { title: `${STARS(stars)} Danke für deine Bewertung!`, description: comment || 'Ohne Kommentar', timestamp: false })], components: [rateRow(guildId, channelId, key, true)] };
  if (interaction.isFromMessage?.() && interaction.update) return interaction.update(thanks);
  return interaction.reply({ ...ok(g, `Danke für deine ${stars}-Sterne-Bewertung! 💛`) });
}

// ── statistics
function duration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '–';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(min, 1)} Min.`;
  const h = ms / HOUR;
  if (h < 48) return `${Math.round(h)} Std.`;
  return `${Math.round(h / 24)} Tage`;
}
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const de = (n, d = 1) => n.toFixed(d).replace('.', ',');

/** Numbers for /ticket statistik (pure, for tests). */
function ticketStats(g, since = 0) {
  const list = g.ticketHistory.filter((e) => e.closedAt >= since);
  const rated = list.filter((e) => e.rating);
  const team = {};
  for (const e of list) {
    const who = e.claimedBy || e.firstResponder || (e.closedBy !== e.userId ? e.closedBy : null);
    if (!who) continue;
    const s = (team[who] ||= { id: who, tickets: 0, ratings: [], responses: [] });
    s.tickets++;
    if (e.rating) s.ratings.push(e.rating.stars);
    if (e.firstResponseAt && e.firstResponder === who) s.responses.push(e.firstResponseAt - e.openedAt);
  }
  const byType = {};
  for (const e of list) byType[e.type] = (byType[e.type] || 0) + 1;
  return {
    closed: list.length, open: Object.keys(g.tickets).length, archived: Object.keys(g.archived).length,
    rating: avg(rated.map((e) => e.rating.stars)), ratings: rated.length,
    response: avg(list.filter((e) => e.firstResponseAt).map((e) => e.firstResponseAt - e.openedAt)),
    byType,
    team: Object.values(team).map((s) => ({ id: s.id, tickets: s.tickets, rating: avg(s.ratings), ratings: s.ratings.length, response: avg(s.responses) }))
      .sort((a, b) => b.tickets - a.tickets || (b.rating ?? 0) - (a.rating ?? 0)),
  };
}

function statsEmbed(g, days) {
  const s = ticketStats(g, days ? Date.now() - days * DAY : 0);
  const medal = ['🥇', '🥈', '🥉'];
  const rows = s.team.slice(0, 15).map((t, i) => `${medal[i] ?? `**${i + 1}.**`} <@${t.id}> – **${t.tickets}** Ticket${t.tickets === 1 ? '' : 's'}${t.rating != null ? ` · ⭐ ${de(t.rating)} (${t.ratings})` : ''}${t.response != null ? ` · Ø Antwort ${duration(t.response)}` : ''}`);
  return embed(g, {
    title: `📊 Ticket-Statistik – ${days ? `letzte ${days} Tage` : 'gesamt'}`,
    description: rows.length ? rows.join('\n') : 'Noch keine geschlossenen Tickets.',
    fields: [
      { name: 'Geschlossen', value: String(s.closed), inline: true }, { name: 'Offen', value: String(s.open), inline: true }, { name: 'Im Archiv', value: String(s.archived), inline: true },
      { name: 'Ø Bewertung', value: s.rating != null ? `⭐ ${de(s.rating)} (${s.ratings})` : '–', inline: true }, { name: 'Ø erste Antwort', value: duration(s.response), inline: true },
      { name: 'Nach Art', value: Object.entries(s.byType).map(([id, n]) => `${typeOf(g, id)?.emoji ?? '🎫'} ${typeOf(g, id)?.label ?? id}: ${n}`).join(' · ') || '–', inline: true },
    ],
  });
}

async function onCommand(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const sub = interaction.options.getSubcommand();
  if (sub === 'statistik') {
    if (!isStaff(interaction.member, g)) return interaction.reply(fail(g, 'Nur für das Team.'));
    return interaction.reply({ embeds: [statsEmbed(g, interaction.options.getInteger('tage'))], flags: 64 });
  }
  const t = g.tickets[interaction.channelId];
  if (!t) return interaction.reply(fail(g, 'Dieser Befehl geht nur in einem offenen Ticket-Kanal.'));
  if (!canHandle(interaction.member, g, t)) return interaction.reply(fail(g, 'Nur das Team, das dieses Ticket sieht.'));
  if (sub === 'schliessen') {
    await interaction.reply(ok(g, 'Ticket wird geschlossen.'));
    return closeTicket(interaction.channel, ctx, interaction.user.id, interaction.options.getString('grund') || '');
  }
  const u = interaction.options.getUser('nutzer', true);
  if (sub === 'hinzufuegen') {
    await interaction.channel.permissionOverwrites.edit(u, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true }, { type: 1, reason: 'Zum Ticket hinzugefügt' });
    return interaction.reply({ embeds: [embed(g, { description: `➕ <@${u.id}> wurde zum Ticket hinzugefügt.`, timestamp: false })] });
  }
  if (u.id === t.userId) return interaction.reply(fail(g, 'Den Ersteller kannst du nicht entfernen – schließ das Ticket stattdessen.'));
  await interaction.channel.permissionOverwrites.delete(u, 'Aus dem Ticket entfernt');
  return interaction.reply({ embeds: [embed(g, { description: `➖ <@${u.id}> wurde aus dem Ticket entfernt.`, timestamp: false })] });
}

// ── activity: keeps tickets open, records the team's first answer
function onMessage(message, ctx) {
  if (!message.guild || message.author?.bot) return false;
  const g = ctx.store.guild(message.guild.id);
  const t = g.tickets[message.channelId];
  if (!t) return false;
  t.lastActivity = Date.now();
  t.remindedAt = null;
  if (!t.firstResponseAt && message.author.id !== t.userId && canHandle(message.member, g, t)) { t.firstResponseAt = Date.now(); t.firstResponder = message.author.id; }
  ctx.store.save();
  return true;
}

/** What to do with one ticket now: 'remind' | 'close' | null (pure, for tests). */
function autoCloseAction(t, cfg, now) {
  if (!cfg?.enabled) return null;
  const last = t.lastActivity ?? t.openedAt ?? now;
  if (t.remindedAt) return now - t.remindedAt >= cfg.closeHours * HOUR ? 'close' : null;
  return now - last >= cfg.remindHours * HOUR ? 'remind' : null;
}

async function tick(ctx, now = Date.now()) {
  for (const guild of ctx.client.guilds.cache.values()) {
    const g = ctx.store.guild(guild.id);
    const cfg = g.config.ticketAutoClose;
    for (const [channelId, t] of Object.entries(g.tickets)) {
      if (t.lastActivity == null) { t.lastActivity = now; ctx.store.save(); continue; } // tickets from before this feature start fresh
      const action = autoCloseAction(t, cfg, now);
      if (!action) continue;
      const ch = guild.channels.cache.get(channelId);
      if (!ch) { delete g.tickets[channelId]; ctx.store.save(); continue; }
      if (action === 'remind') {
        t.remindedAt = now;
        ctx.store.save();
        await ch.send({
          content: `<@${t.userId}>`,
          embeds: [embed(g, { title: '⏰ Ist dein Anliegen noch offen?', description: `In diesem Ticket wurde seit ${cfg.remindHours} Stunden nichts geschrieben.
Wenn niemand antwortet, wird es <t:${Math.floor((now + cfg.closeHours * HOUR) / 1000)}:R> automatisch geschlossen. Schreib einfach etwas, damit es offen bleibt.`, timestamp: false })],
          allowedMentions: { users: [t.userId] },
        }).catch(() => {});
      } else {
        await closeTicket(ch, ctx, ctx.client.user.id, `Automatisch geschlossen – ${cfg.remindHours + cfg.closeHours} Stunden ohne Antwort`);
        await ctx.log(guild, { title: '🔒 Ticket automatisch geschlossen', description: `#${pad(t.no)} von <@${t.userId}> – keine Antwort`, color: 0x95a5a6 });
      }
    }
    // archived tickets are deleted after ticketArchiveDays
    for (const [channelId, a] of Object.entries(g.archived)) {
      if (now - a.closedAt < archiveDays(g) * DAY) continue;
      delete g.archived[channelId];
      ctx.store.save();
      await guild.channels.cache.get(channelId)?.delete('Archiv: Ticket abgelaufen').catch(() => {});
    }
  }
}

module.exports = {
  onMessage, autoCloseAction, tick, panel, onSelect, onCreate, onClaim, onCloseButton, onCloseConfirm, onCommand, onReopen, onDelete,
  onRateButton, onRateModal, closeTicket, privateChannel, isStaff, canHandle, staffIds, leadIds, teamIds, staffPing, fetchAll, ensureLeads,
  ticketStats, questionsOf, templateOf, DEFAULT_QUESTIONS, DEFAULT_TEMPLATES, duration,
};
