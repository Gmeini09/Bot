'use strict';
// Ticket transcript as one self-contained HTML file that looks like Discord (dark theme):
// avatars, names, grouped messages, Markdown, mentions, embeds, images and files.

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = (c) => (typeof c === 'number' ? `#${c.toString(16).padStart(6, '0')}` : typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c) ? (c.startsWith('#') ? c : `#${c}`) : '#4f545c');
const fmtDate = (ms) => new Date(ms).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtTime = (ms) => new Date(ms).toLocaleTimeString('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' });
const IMG = /\.(png|jpe?g|gif|webp)(\?|$)/i;

/** Discord Markdown → HTML (escaped first, so nothing in a message can inject markup). */
function markdown(text, mentions = {}) {
  const blocks = [];
  let s = esc(text).replace(/```(?:[a-z0-9+-]*\n)?([\s\S]*?)```/gi, (_, code) => { blocks.push(`<pre>${code.replace(/^\n|\n$/g, '')}</pre>`); return `\u0000${blocks.length - 1}\u0000`; });
  s = s.replace(/`([^`\n]+)`/g, (_, code) => { blocks.push(`<code>${code}</code>`); return `\u0000${blocks.length - 1}\u0000`; });
  s = s
    .replace(/&lt;@!?(\d+)&gt;/g, (_, id) => `<span class="mention">@${esc(mentions.users?.[id] ?? id)}</span>`)
    .replace(/&lt;@&amp;(\d+)&gt;/g, (_, id) => `<span class="mention">@${esc(mentions.roles?.[id] ?? 'Rolle')}</span>`)
    .replace(/&lt;#(\d+)&gt;/g, (_, id) => `<span class="mention">#${esc(mentions.channels?.[id] ?? 'kanal')}</span>`)
    .replace(/&lt;t:(\d+)(?::[a-zA-Z])?&gt;/g, (_, t) => `<span class="ts">${fmtDate(Number(t) * 1000)}</span>`)
    .replace(/&lt;a?:(\w+):\d+&gt;/g, ':$1:')
    .replace(/\*\*(.+?)\*\*/gs, '<b>$1</b>')
    .replace(/__(.+?)__/gs, '<u>$1</u>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<i>$2</i>')
    .replace(/~~(.+?)~~/gs, '<s>$1</s>')
    .replace(/\|\|(.+?)\|\|/gs, '<span class="spoiler">$1</span>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
    .replace(/^&gt; (.*)$/gm, '<span class="quote">$1</span>')
    .replace(/\n/g, '<br>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[Number(i)]);
}

function embedHtml(e, mentions) {
  const parts = [];
  if (e.author) parts.push(`<div class="e-author">${esc(e.author)}</div>`);
  if (e.title) parts.push(`<div class="e-title">${markdown(e.title, mentions)}</div>`);
  if (e.description) parts.push(`<div class="e-desc">${markdown(e.description, mentions)}</div>`);
  if (e.fields?.length) parts.push(`<div class="e-fields">${e.fields.map((f) => `<div class="e-field${f.inline ? ' inline' : ''}"><div class="e-fname">${markdown(f.name, mentions)}</div><div class="e-fval">${markdown(f.value, mentions)}</div></div>`).join('')}</div>`);
  if (e.image) parts.push(`<img class="e-img" src="${esc(e.image)}" alt="">`);
  if (e.footer) parts.push(`<div class="e-footer">${esc(e.footer)}</div>`);
  return `<div class="embed" style="border-color:${hex(e.color)}">${parts.join('')}</div>`;
}

function filesHtml(m) {
  const files = m.files?.length ? m.files : (m.attachments || []).map((url) => ({ url, name: String(url).split('/').pop().split('?')[0] }));
  return files.map((f) => (IMG.test(f.name || f.url) || /^image\//.test(f.type || '')
    ? `<a href="${esc(f.url)}" target="_blank" rel="noopener"><img class="att-img" src="${esc(f.url)}" alt="${esc(f.name)}"></a>`
    : `<a class="att-file" href="${esc(f.url)}" target="_blank" rel="noopener">📎 ${esc(f.name || 'Datei')}</a>`)).join('');
}

const initials = (name) => esc(String(name || '?').trim().slice(0, 1).toUpperCase());

/**
 * @param {object} o
 * @param {string} o.guildName  @param {string} o.channelName  @param {string} [o.icon]
 * @param {Array<[string,string]>} o.info  label/value rows for the header
 * @param {Array} o.messages  from tickets.fetchAll (oldest first)
 */
function htmlTranscript({ guildName, channelName, icon, info = [], messages = [], color }) {
  const groups = [];
  for (const m of messages) {
    const last = groups[groups.length - 1];
    const key = m.authorId || m.author;
    if (last && last.key === key && m.createdTimestamp - last.end < 7 * 60_000) { last.msgs.push(m); last.end = m.createdTimestamp; }
    else groups.push({ key, first: m, msgs: [m], end: m.createdTimestamp });
  }
  const body = groups.map(({ first, msgs }) => {
    const name = first.authorName || first.author || '?';
    const avatar = first.avatar ? `<img class="avatar" src="${esc(first.avatar)}" alt="">` : `<div class="avatar ph">${initials(name)}</div>`;
    const items = msgs.map((m, i) => `<div class="msg"${i ? ` title="${fmtDate(m.createdTimestamp)}"` : ''}>${i ? `<span class="hover-time">${fmtTime(m.createdTimestamp)}</span>` : ''}${m.content ? `<div class="text">${markdown(m.content, m.mentions)}</div>` : ''}${(m.embedList || []).map((e) => embedHtml(e, m.mentions)).join('')}${filesHtml(m)}</div>`).join('');
    return `<div class="group">${avatar}<div class="content"><div class="head"><span class="name"${first.bot ? '' : ''}>${esc(name)}</span>${first.bot ? '<span class="bot">BOT</span>' : ''}<span class="time">${fmtDate(first.createdTimestamp)}</span></div>${items}</div></div>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(channelName)} – ${esc(guildName)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#313338;color:#dbdee1;font:15px/1.375 "gg sans","Noto Sans","Helvetica Neue",Helvetica,Arial,sans-serif}
header{background:#2b2d31;padding:20px 24px;border-bottom:1px solid #1f2023;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header .gicon{width:56px;height:56px;border-radius:16px;background:${hex(color)};display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:700;color:#fff;overflow:hidden}
header .gicon img{width:100%;height:100%;object-fit:cover}
header h1{margin:0;font-size:20px;color:#f2f3f5}header .ch{color:#949ba4;font-size:15px;margin-top:2px}
.info{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px 20px;padding:14px 24px;background:#2b2d31;border-bottom:1px solid #1f2023}
.info div{font-size:13px}.info b{display:block;color:#949ba4;font-size:11px;text-transform:uppercase;letter-spacing:.02em;font-weight:700}
main{padding:16px 0 40px}.group{display:flex;gap:16px;padding:2px 24px;margin-top:17px}.group:hover{background:#2e3035}
.avatar{width:40px;height:40px;border-radius:50%;flex:none;margin-top:2px;object-fit:cover}.avatar.ph{background:#5865f2;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700}
.content{min-width:0;flex:1}.head{display:flex;align-items:baseline;gap:8px}.name{color:#f2f3f5;font-weight:600}
.bot{background:#5865f2;color:#fff;font-size:10px;font-weight:700;padding:1px 5px;border-radius:4px;position:relative;top:-1px}
.time{color:#949ba4;font-size:12px}.msg{position:relative;padding:1px 0}.hover-time{position:absolute;left:-58px;width:44px;text-align:right;color:#949ba4;font-size:11px;top:4px;opacity:0}.msg:hover .hover-time{opacity:1}
.text{white-space:normal;word-wrap:break-word}a{color:#00a8fc;text-decoration:none}a:hover{text-decoration:underline}
.mention{background:rgba(88,101,242,.3);color:#c9cdfb;border-radius:3px;padding:0 2px;font-weight:500}.ts{background:#3f4147;border-radius:3px;padding:0 2px}
code{background:#2b2d31;border-radius:3px;padding:.1em .3em;font-family:Consolas,"Courier New",monospace;font-size:85%}
pre{background:#2b2d31;border:1px solid #1e1f22;border-radius:4px;padding:8px;font-family:Consolas,"Courier New",monospace;font-size:85%;white-space:pre-wrap;margin:4px 0}
.quote{display:block;border-left:4px solid #4e5058;padding-left:10px}.spoiler{background:#1e1f22;color:transparent;border-radius:3px;cursor:pointer}.spoiler:hover{color:inherit}
.embed{background:#2b2d31;border-left:4px solid;border-radius:4px;padding:8px 16px 12px 12px;margin:6px 0;max-width:520px}
.e-author{font-size:13px;font-weight:600;margin-top:4px}.e-title{color:#f2f3f5;font-weight:600;margin-top:6px}.e-desc{font-size:14px;margin-top:6px}
.e-fields{display:flex;flex-wrap:wrap;gap:8px 16px;margin-top:8px}.e-field{flex:1 1 100%;font-size:14px}.e-field.inline{flex:1 1 140px}.e-fname{color:#f2f3f5;font-weight:600;margin-bottom:2px}
.e-img{max-width:100%;border-radius:4px;margin-top:12px}.e-footer{font-size:12px;color:#949ba4;margin-top:8px}
.att-img{max-width:400px;max-height:300px;border-radius:8px;margin:6px 8px 0 0;display:inline-block}
.att-file{display:inline-block;background:#2b2d31;border:1px solid #1e1f22;border-radius:8px;padding:10px 14px;margin:6px 8px 0 0}
footer{color:#949ba4;font-size:12px;text-align:center;padding:16px;border-top:1px solid #1f2023}
.empty{color:#949ba4;padding:24px;text-align:center}
@media(max-width:600px){.group{gap:10px;padding:2px 12px}.hover-time{display:none}.att-img{max-width:100%}}
</style></head><body>
<header><div class="gicon">${icon ? `<img src="${esc(icon)}" alt="">` : initials(guildName)}</div><div><h1>${esc(guildName)}</h1><div class="ch"># ${esc(channelName)}</div></div></header>
${info.length ? `<section class="info">${info.map(([k, v]) => `<div><b>${esc(k)}</b>${esc(v)}</div>`).join('')}</section>` : ''}
<main>${body || '<div class="empty">Keine Nachrichten</div>'}</main>
<footer>${messages.length} Nachrichten · Transkript erstellt am ${fmtDate(Date.now())}</footer>
</body></html>`;
}

module.exports = { htmlTranscript, markdown, esc };
