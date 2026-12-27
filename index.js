import { saveChatConditional, eventSource, event_types } from '../../../../script.js';
import { getContext, renderExtensionTemplateAsync } from '../../../extensions.js';

const EXT_NAME = 'continuity-debugger';
const EXT_FOLDER = `third-party/${EXT_NAME}`;

const pendingDiffs = new Map(); // diffId -> { mesid, original, replacement, spanId }

function getActiveCardsText(ctx) {
  const cards = [];
  if (ctx.groupId) {
    const group = ctx.groups?.find(g => g.id === ctx.groupId);
    if (group?.members) {
      for (const avatar of group.members) {
        const ch = ctx.characters.find(c => c.avatar === avatar);
        if (ch) cards.push(formatCard(ch));
      }
    }
  } else if (ctx.characterId !== undefined && ctx.characters[ctx.characterId]) {
    cards.push(formatCard(ctx.characters[ctx.characterId]));
  }
  return cards.join('\n\n---\n\n');
}

function formatCard(ch) {
  const d = ch.data || ch;
  return [
    `[CHARACTER CARD: ${ch.name || d.name}]`,
    d.description ? `Description: ${d.description}` : '',
    d.personality ? `Personality: ${d.personality}` : '',
    d.scenario ? `Scenario: ${d.scenario}` : '',
    d.mes_example ? `Example Dialogue: ${d.mes_example}` : '',
    d.system_prompt ? `System Prompt: ${d.system_prompt}` : '',
  ].filter(Boolean).join('\n');
}

// Lightweight normalized substring matcher to handle minor punctuation/whitespace drift
function findFuzzyRange(haystack, needle) {
  const exactIdx = haystack.indexOf(needle);
  if (exactIdx !== -1) return { start: exactIdx, end: exactIdx + needle.length };

  const norm = s => s.toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();
  const nNeedle = norm(needle);
  if (!nNeedle) return null;

  // Fallback: match first/last 4 words if exact fails
  const words = nNeedle.split(' ');
  const anchor = words.slice(0, Math.min(4, words.length)).join(' ');
  const hWords = haystack.split(/(\s+)/);
  let rebuilt = '';
  let charMap = [];
  for (let i = 0; i < hWords.length; i++) {
    const cleaned = norm(hWords[i]);
    if (cleaned) {
      charMap.push({ start: rebuilt.length, end: rebuilt.length + hWords[i].length, text: cleaned });
    }
    rebuilt += hWords[i];
  }
  const flat = charMap.map(w => w.text).join(' ');
  const aIdx = flat.indexOf(anchor);
  if (aIdx === -1) return null;

  const prefixWords = flat.slice(0, aIdx).trim().split(' ').filter(Boolean).length;
  const startObj = charMap[prefixWords];
  const endObj = charMap[Math.min(prefixWords + words.length - 1, charMap.length - 1)];
  if (!startObj || !endObj) return null;
  return { start: startObj.start, end: endObj.end };
}

function clearAllDiffs() {
  for (const [, info] of pendingDiffs) {
    const mesEl = document.querySelector(`.mes[mesid="${info.mesid}"] .mes_text`);
    if (mesEl && info.originalHtml !== undefined) {
      mesEl.innerHTML = info.originalHtml;
    }
  }
  pendingDiffs.clear();
  document.querySelectorAll('mark.cd-highlight-pulse').forEach(el => {
    el.replaceWith(document.createTextNode(el.textContent));
  });
  document.getElementById('cd-summary')?.classList.add('cd-hidden');
  document.getElementById('cd-card-findings')?.classList.add('cd-hidden');
  setStatus('Cleared.');
}

function setStatus(msg) {
  const el = document.getElementById('cd-status');
  if (el) el.textContent = msg;
}

async function callAuditLLM(promptText, useAlt, altCfg, bypassPrompt) {
  if (useAlt && altCfg.url) {
    const headers = { 'Content-Type': 'application/json' };
    if (altCfg.key) headers['Authorization'] = `Bearer ${altCfg.key}`;
    const res = await fetch(altCfg.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: altCfg.model || undefined,
        messages: [
          { role: 'system', content: 'You are an objective roleplay continuity editor. Respond ONLY with valid JSON.' },
          { role: 'user', content: promptText },
        ],
        temperature: 0.2,
      }),
    });
    const data = await res.json();
    return data.choices?.[0]?.message?.content ?? JSON.stringify(data);
  }

  const ctx = getContext();
  const sysPrompt = 'You are an objective roleplay continuity editor. Respond ONLY with valid JSON.';

  if (bypassPrompt && typeof ctx.generateRaw === 'function') {
    return await ctx.generateRaw({
      prompt: promptText,
      systemPrompt: sysPrompt,
    });
  }

  return await ctx.generateQuietPrompt({
    quietPrompt: promptText,
    skipWIAN: true,
    quietToLoud: false,
  });
}

function buildAuditPrompt(question, messages, startIdx, cardsText, includeCards, highlightOnly) {
  const transcript = messages
    .map((m, i) => `[MSG ${startIdx + i}] ${m.name}: ${m.mes}`)
    .join('\n\n');

  const trackerState = window.outfitTrackerAPI?.getState?.();
  const trackerBlock = trackerState
    ? `TRACKED OUTFIT / GEAR STATE (dynamically managed—do NOT flag these items as missing from the character card):\n${JSON.stringify(trackerState, null, 2)}\n\n`
    : '';

  return `Analyze the roleplay transcript below to answer this continuity issue:
"${question}"

${includeCards && cardsText ? `ACTIVE CHARACTER CARD(S):\n${cardsText}\n\n` : ''}${trackerBlock}RECENT TRANSCRIPT:
${transcript}

Return ONLY a valid JSON object with this exact schema (no markdown fences, no extra prose):
{
  "root_cause_summary": "Brief explanation of where the confusion started and why.",
  "card_conflicts": ["List any contradictions found inside the character card(s), or empty array"],
  "tracker_changes": [
    {
      "character": "Character Name",
      "action": "update",
      "item": "Item Name",
      "new_description": "Updated description or status (empty if removing)",
      "reason": "short note"
    }
  ],
  "changes": [
    {
      "message_id": 12,
      "original_snippet": "exact substring from that message",
      "suggested_replacement": "${highlightOnly ? '' : 'minimal rewritten snippet that fixes the continuity'}",
      "reason": "short note"
    }
  ]
}`;
}

function parseJsonResponse(raw) {
  const cleaned = raw.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Model did not return valid JSON.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

function applyDiffToDOM(item, idx, highlightOnly) {
  const ctx = getContext();
  const mesid = Number(item.message_id);
  const msg = ctx.chat[mesid];
  if (!msg) return;

  const mesEl = document.querySelector(`.mes[mesid="${mesid}"] .mes_text`);
  if (!mesEl) return;

  const range = findFuzzyRange(mesEl.innerHTML, item.original_snippet);
  if (!range) return;

  const diffId = `cd-diff-${idx}`;
  const matchedText = mesEl.innerHTML.slice(range.start, range.end);

  if (highlightOnly) {
    const replacementHtml = `<mark class="cd-highlight-pulse" title="${escapeAttr(item.reason || '')}">${matchedText}</mark>`;
    mesEl.innerHTML = mesEl.innerHTML.slice(0, range.start) + replacementHtml + mesEl.innerHTML.slice(range.end);
    mesEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const originalHtml = mesEl.innerHTML;
  const controlHtml = `
    <span id="${diffId}" class="cd-diff-wrapper">
      <del class="cd-diff-old">${matchedText}</del>
      <ins class="cd-diff-new">${escapeHtml(item.suggested_replacement)}</ins>
      <span class="cd-diff-controls">
        <button class="cd-diff-btn accept" data-id="${diffId}">Accept</button>
        <button class="cd-diff-btn edit" data-id="${diffId}">Edit</button>
        <button class="cd-diff-btn ignore" data-id="${diffId}">Ignore</button>
      </span>
    </span>
  `;

  mesEl.innerHTML = originalHtml.slice(0, range.start) + controlHtml + originalHtml.slice(range.end);
  pendingDiffs.set(diffId, {
    mesid,
    originalSnippet: item.original_snippet,
    suggested: item.suggested_replacement,
    originalHtml,
    matchedText,
  });

  bindDiffButtons(diffId);
}

function bindDiffButtons(diffId) {
  const wrapper = document.getElementById(diffId);
  if (!wrapper) return;
  const info = pendingDiffs.get(diffId);

  wrapper.querySelector('.accept')?.addEventListener('click', async () => {
    await commitEdit(diffId, info.suggested);
  });

  wrapper.querySelector('.edit')?.addEventListener('click', async () => {
    const custom = prompt('Edit replacement text:', info.suggested);
    if (custom !== null) await commitEdit(diffId, custom);
  });

  wrapper.querySelector('.ignore')?.addEventListener('click', () => {
    wrapper.replaceWith(document.createTextNode(info.matchedText));
    pendingDiffs.delete(diffId);
    checkDone();
  });
}

async function commitEdit(diffId, newText) {
  const ctx = getContext();
  const info = pendingDiffs.get(diffId);
  if (!info) return;

  const msg = ctx.chat[info.mesid];
  const range = findFuzzyRange(msg.mes, info.originalSnippet);
  if (range) {
    msg.mes = msg.mes.slice(0, range.start) + newText + msg.mes.slice(range.end);
    await saveChatConditional();
  }

  const wrapper = document.getElementById(diffId);
  if (wrapper) wrapper.replaceWith(document.createTextNode(newText));
  pendingDiffs.delete(diffId);
  checkDone();
}

function checkDone() {
  if (pendingDiffs.size === 0) {
    setStatus('All changes resolved. Extension idle.');
  } else {
    setStatus(`${pendingDiffs.size} change(s) remaining.`);
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s]));
}
function escapeAttr(str) {
  return escapeHtml(str);
}

async function runAudit() {
  const question = document.getElementById('cd-question').value.trim();
  if (!question) return setStatus('Please enter a continuity question.');

  const scope = Math.max(2, Number(document.getElementById('cd-scope').value) || 20);
  const includeCards = document.getElementById('cd-include-cards').checked;
  const highlightOnly = document.getElementById('cd-highlight-only').checked;
  const bypassPrompt = document.getElementById('cd-bypass-prompt').checked;

  const altCfg = {
    url: document.getElementById('cd-alt-url').value.trim(),
    key: document.getElementById('cd-alt-key').value.trim(),
    model: document.getElementById('cd-alt-model').value.trim(),
  };

  const ctx = getContext();
  const startIdx = Math.max(0, ctx.chat.length - scope);
  const recentMessages = ctx.chat.slice(startIdx);
  const cardsText = includeCards ? getActiveCardsText(ctx) : '';

  setStatus('Scanning history...');
  try {
    const prompt = buildAuditPrompt(question, recentMessages, startIdx, cardsText, includeCards, highlightOnly);
    const raw = await callAuditLLM(prompt, Boolean(altCfg.url), altCfg, bypassPrompt);
    const result = parseJsonResponse(raw);

    const summaryEl = document.getElementById('cd-summary');
    summaryEl.textContent = `Root Cause: ${result.root_cause_summary || 'None identified.'}`;
    summaryEl.classList.remove('cd-hidden');

    const cardEl = document.getElementById('cd-card-findings');
    if (result.card_conflicts?.length) {
      cardEl.textContent = `Card Conflicts:\n• ${result.card_conflicts.join('\n• ')}`;
      cardEl.classList.remove('cd-hidden');
    } else {
      cardEl.classList.add('cd-hidden');
    }

    const trackerEl = document.getElementById('cd-tracker-findings');
    trackerEl.innerHTML = '';
    if (result.tracker_changes?.length && window.outfitTrackerAPI) {
      const header = document.createElement('div');
      header.innerHTML = '<strong>Suggested Tracker Updates:</strong>';
      trackerEl.appendChild(header);
    
      result.tracker_changes.forEach(tc => {
        const row = document.createElement('div');
        row.style.marginTop = '6px';
        row.innerHTML = `
          <div>• <strong>${escapeHtml(tc.character)}</strong> — ${escapeHtml(tc.action)} <em>${escapeHtml(tc.item)}</em>${tc.new_description ? `: "${escapeHtml(tc.new_description)}"` : ''} (${escapeHtml(tc.reason || '')})</div>
          <div class="cd-diff-controls" style="margin-left:0; margin-top:4px;">
            <button class="cd-diff-btn accept">Apply to Tracker</button>
            <button class="cd-diff-btn ignore">Ignore</button>
          </div>
        `;
    
        row.querySelector('.accept').addEventListener('click', async () => {
          try {
            const ok = tc.action === 'remove'
              ? await window.outfitTrackerAPI.removeItem(tc.character, tc.item)
              : await window.outfitTrackerAPI.updateItem(tc.character, tc.item, {
                  description: tc.new_description,
                });
        
            if (ok) {
              row.remove();
              if (!trackerEl.querySelector('.cd-diff-controls')) trackerEl.classList.add('cd-hidden');
              setStatus(`Updated tracker for ${tc.character}: ${tc.item}`);
            } else {
              console.warn('[continuity-debugger] Tracker update returned false:', tc);
              setStatus(`Could not find "${tc.item}" under "${tc.character}" in tracker.`);
            }
          } catch (err) {
            console.error('[continuity-debugger] Tracker update failed:', err);
            setStatus(`Tracker error: ${err.message}`);
          }
        });
    
        row.querySelector('.ignore').addEventListener('click', () => {
          row.remove();
          if (!trackerEl.querySelector('.cd-diff-controls')) trackerEl.classList.add('cd-hidden');
        });
    
        trackerEl.appendChild(row);
      });
    
      trackerEl.classList.remove('cd-hidden');
    } else {
      trackerEl.classList.add('cd-hidden');
    }
    
    (result.changes || []).forEach((item, idx) => applyDiffToDOM(item, idx, highlightOnly));
    setStatus(
      highlightOnly
        ? `Highlighted ${result.changes?.length || 0} spot(s).`
        : `${pendingDiffs.size} inline diff(s) ready for review.`
    );
  } catch (err) {
    console.error(`[${EXT_NAME}]`, err);
    setStatus(`Error: ${err.message}`);
  }
}

function makeDraggable(panel, handle) {
  let offsetX = 0, offsetY = 0, dragging = false;
  handle.addEventListener('mousedown', e => {
    dragging = true;
    const rect = panel.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
  });
  window.addEventListener('mousemove', e => {
    if (!dragging) return;
    panel.style.left = `${e.clientX - offsetX}px`;
    panel.style.top = `${e.clientY - offsetY}px`;
    panel.style.right = 'auto';
  });
  window.addEventListener('mouseup', () => { dragging = false; });
}

jQuery(async () => {
  const panelHtml = await renderExtensionTemplateAsync(EXT_FOLDER, 'panel');
  $('body').append(panelHtml);

  const wandBtn = $(`
    <div id="cd-wand-btn" class="list-group-item flex-container flexGap5">
      <div class="fa-solid fa-magnifying-glass-chart extensionsMenuExtensionButton"></div>
      <span>Continuity Debugger</span>
    </div>
  `);
  $('#extensionsMenu').append(wandBtn);

  const panel = document.getElementById('cd-panel');
  wandBtn.on('click', () => panel.classList.toggle('cd-hidden'));
  document.getElementById('cd-close-btn').addEventListener('click', () => panel.classList.add('cd-hidden'));
  document.getElementById('cd-run-btn').addEventListener('click', runAudit);
  document.getElementById('cd-clear-btn').addEventListener('click', clearAllDiffs);
  document.getElementById('cd-tracker-findings')?.classList.add('cd-hidden');

  makeDraggable(panel, document.getElementById('cd-header'));
  eventSource.on(event_types.CHAT_CHANGED, clearAllDiffs);
});
