import React, { useState } from 'react';
import {
  compileCardDSL,
  extractKeywordsFromClause,
  FORMAT_RULES,
  getLegalTargetsForRequirement,
  parsePtModString,
  validateDeckLegality,
  type CardObject,
  type Color,
  type EnginePrompt,
  type GameAction,
  type GameFormat,
  type GameState,
  type LegalityReport,
  type ModalSpellOption,
  type ZoneId
} from '@mind-sculptor/engine';
import {
  fetchScryfallCardByName,
  fetchScryfallDeck,
  getDisplayCardImg,
  parseDecklistText,
  SAMPLE_DECKS,
  searchScryfallTokens,
  type ScryfallTokenResult
} from '../services/scryfall.js';
import { getMetaDecksForFormat } from '../data/metaDecks.js';

export const LayersModal: React.FC<{
  state: GameState;
  seatIdx: number;
  onDispatch: (a: GameAction) => void;
  onClose: () => void;
}> = ({ state, seatIdx, onDispatch, onClose }) => {
  const [kind, setKind] = useState<'l7c_mod' | 'l7b_set' | 'l6_kw' | 'l6_lose' | 'l4_moon' | 'l7d_switch'>('l7c_mod');
  const [scope, setScope] = useState<'your_creatures' | 'all_creatures' | 'opponent_creatures' | 'nonbasic_lands'>('your_creatures');
  const [val, setVal] = useState('+2/+2');
  const [duration, setDuration] = useState<'eot' | 'permanent'>('eot');

  const addEffect = () => {
    const base = {
      subId: `manual_${Date.now()}`,
      enabled: true,
      sourceName: 'Manual Effect',
      sourceSeat: seatIdx,
      scope,
      duration
    };
    if (kind === 'l7c_mod') {
      const p = parsePtModString(val);
      onDispatch({
        type: 'ADD_MANUAL_CONTINUOUS_EFFECT',
        seatIdx,
        effect: { ...base, layer: 7, sublayer: '7c', modPower: p.modP, modToughness: p.modT, summary: `${scope} get ${val}` }
      });
    } else if (kind === 'l7b_set') {
      const p = parsePtModString(val);
      onDispatch({
        type: 'ADD_MANUAL_CONTINUOUS_EFFECT',
        seatIdx,
        effect: { ...base, layer: 7, sublayer: '7b', setPower: p.setP ?? 1, setToughness: p.setT ?? 1, summary: `${scope} base ${val}` }
      });
    } else if (kind === 'l6_kw') {
      const kws = extractKeywordsFromClause(val);
      onDispatch({
        type: 'ADD_MANUAL_CONTINUOUS_EFFECT',
        seatIdx,
        effect: { ...base, layer: 6, addKeywords: kws, summary: `${scope} have ${kws.join(', ')}` }
      });
    } else if (kind === 'l6_lose') {
      onDispatch({
        type: 'ADD_MANUAL_CONTINUOUS_EFFECT',
        seatIdx,
        effect: { ...base, layer: 6, removeAllAbilities: true, summary: `${scope} lose all abilities` }
      });
    } else if (kind === 'l4_moon') {
      onDispatch({
        type: 'ADD_MANUAL_CONTINUOUS_EFFECT',
        seatIdx,
        effect: { ...base, layer: 4, scope: 'nonbasic_lands', setLandSubtype: 'Mountain', removeLandAbilities: true, summary: 'Nonbasic lands are Mountains' }
      });
    } else {
      onDispatch({
        type: 'ADD_MANUAL_CONTINUOUS_EFFECT',
        seatIdx,
        effect: { ...base, layer: 7, sublayer: '7d', switchPT: true, summary: `${scope} switch P/T` }
      });
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>✨ CR 613 Continuous Effects &amp; Layering</h3>
          <button type="button" onClick={onClose}>&times;</button>
        </div>
        <div className="modal-body">
          {state.derived.activeEffects.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--muted)' }}>No active continuous effects on the battlefield.</p>
          ) : (
            state.derived.activeEffects.map(eff => (
              <div key={eff.id} className="lobby-row" style={{ justifyContent: 'space-between', padding: '6px 8px', background: '#0b1220', borderRadius: 8, opacity: eff.enabled ? 1 : 0.45 }}>
                <div>
                  <span className="badge accent">L{eff.sublayer || eff.layer}</span>{' '}
                  <strong>{eff.sourceName}</strong> <span style={{ fontSize: 11, color: 'var(--muted)' }}>({eff.auto ? 'Auto' : eff.duration})</span>
                  <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 2 }}>{eff.summary}</div>
                </div>
                <div className="lobby-row">
                  <button type="button" onClick={() => onDispatch({ type: 'TOGGLE_CONTINUOUS_EFFECT', seatIdx, effectId: eff.id })}>
                    {eff.enabled ? 'On' : 'Off'}
                  </button>
                  {!eff.auto && (
                    <button type="button" className="danger" onClick={() => onDispatch({ type: 'REMOVE_MANUAL_CONTINUOUS_EFFECT', seatIdx, effectId: eff.id })}>
                      &times;
                    </button>
                  )}
                </div>
              </div>
            ))
          )}

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <strong style={{ fontSize: 12 }}>+ Add Manual Continuous Effect</strong>
            <div className="lobby-row" style={{ marginTop: 6 }}>
              <select value={kind} onChange={e => setKind(e.target.value as any)}>
                <option value="l7c_mod">Layer 7c: P/T Mod (+X/+Y)</option>
                <option value="l7b_set">Layer 7b: Set Base P/T (X/Y)</option>
                <option value="l6_kw">Layer 6: Grant Keywords</option>
                <option value="l6_lose">Layer 6: Lose All Abilities</option>
                <option value="l4_moon">Layer 4: Nonbasics → Mountains</option>
                <option value="l7d_switch">Layer 7d: Switch P/T</option>
              </select>
              <select value={scope} onChange={e => setScope(e.target.value as any)}>
                <option value="your_creatures">Your Creatures</option>
                <option value="all_creatures">All Creatures</option>
                <option value="opponent_creatures">Opponents' Creatures</option>
                <option value="nonbasic_lands">Nonbasic Lands</option>
              </select>
              <input style={{ width: 120 }} value={val} onChange={e => setVal(e.target.value)} />
              <select value={duration} onChange={e => setDuration(e.target.value as any)}>
                <option value="eot">Until EOT</option>
                <option value="permanent">Permanent</option>
              </select>
              <button type="button" className="primary" onClick={addEffect}>Add</button>
            </div>
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
};

export const ZoneDrawerModal: React.FC<{
  state: GameState;
  seatIdx: number;
  viewerSeat: number;
  initialZone: ZoneId;
  onDispatch: (a: GameAction) => void;
  onInspect: (c: CardObject) => void;
  onClose: () => void;
}> = ({ state, seatIdx, viewerSeat, initialZone, onDispatch, onInspect, onClose }) => {
  const isStrict = state.rulesMode === 'STRICT';
  const isOwnSeat = seatIdx === viewerSeat;
  const allowedTabs: ZoneId[] =
    !isOwnSeat && isStrict
      ? ['command', 'graveyard', 'exile']
      : ['command', 'graveyard', 'exile', 'library', 'hand'];
  const safeInitial: ZoneId = allowedTabs.includes(initialZone) ? initialZone : 'graveyard';
  const [tab, setTab] = useState<ZoneId>(safeInitial);
  const [query, setQuery] = useState('');
  const activeTab: ZoneId = allowedTabs.includes(tab) ? tab : 'graveyard';
  const player = state.players[seatIdx];
  const rawIds = player ? player.zones[activeTab] : [];
  // Library & Graveyard display top-to-bottom (most recent / top card first!)
  const orderedIds = activeTab === 'library' || activeTab === 'graveyard' ? [...rawIds].reverse() : rawIds;
  const cards = orderedIds
    .map((id, idx) => ({ card: state.cards[id], pos: idx + 1 }))
    .filter((entry): entry is { card: CardObject; pos: number } => Boolean(entry.card))
    .filter(
      ({ card }) =>
        !query.trim() ||
        card.name.toLowerCase().includes(query.toLowerCase()) ||
        card.typeLine.toLowerCase().includes(query.toLowerCase())
    );
  const allowSandboxMoves = !isStrict;
  const hasPriority = state.priority.holderSeat === viewerSeat;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card zone-drawer-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>
            {player?.name || 'Seat'} &mdash; {activeTab.toUpperCase()} ({rawIds.length})
            {!isOwnSeat && isStrict ? ' · Read-Only' : ''}
          </h3>
          <button type="button" onClick={onClose}>&times;</button>
        </div>

        <div className="lobby-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <div className="lobby-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {allowedTabs.map(z => (
              <button
                key={z}
                type="button"
                className={activeTab === z ? 'active-pill' : ''}
                onClick={() => {
                  if (z !== activeTab) {
                    onDispatch({ type: 'INSPECT_ZONE', seatIdx: viewerSeat, targetSeat: seatIdx, zone: z });
                  }
                  setTab(z);
                }}
              >
                {z === 'command' ? '👑 CMD' : z.toUpperCase()} ({player?.zones[z].length || 0})
              </button>
            ))}
          </div>

          {/* Zone-Specific Header Actions (for your own seat) */}
          {isOwnSeat && activeTab === 'library' && (
            <div className="lobby-row" style={{ gap: 5 }}>
              <button type="button" onClick={() => onDispatch({ type: 'DRAW_CARD', seatIdx, count: 1 })}>🃏 Draw 1</button>
              <button type="button" onClick={() => onDispatch({ type: 'MANUAL_SCRY_SURVEIL', seatIdx, mode: 'scry', count: 1 })}>🔮 Scry 1</button>
              <button type="button" onClick={() => onDispatch({ type: 'MANUAL_SCRY_SURVEIL', seatIdx, mode: 'surveil', count: 1 })}>👁️ Surveil 1</button>
              <button type="button" onClick={() => onDispatch({ type: 'SHUFFLE_LIBRARY', seatIdx, targetSeat: seatIdx })}>🔀 Shuffle</button>
            </div>
          )}
          {isOwnSeat && activeTab === 'command' && player && (
            <span className="badge accent">Commander Tax: +{player.commanderTax}</span>
          )}
        </div>

        <input value={query} onChange={e => setQuery(e.target.value)} placeholder={`Filter cards in ${activeTab} by name or type...`} />

        <div className="modal-body">
          {cards.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'center', padding: 18 }}>
              No matching cards in {activeTab}.
            </p>
          ) : (
            <div className="zone-card-grid">
              {cards.map(({ card: c, pos }) => {
                const canCastCmd = activeTab === 'command' && isOwnSeat && hasPriority;
                const canCastFromExile =
                  activeTab === 'exile' &&
                  hasPriority &&
                  c.playableFromExileBy !== undefined &&
                  c.playableFromExileBy[viewerSeat] >= state.turnNumber;

                return (
                  <div
                    key={c.id}
                    className={`zone-card-item ${canCastCmd || canCastFromExile ? 'is-castable' : ''}`}
                    onMouseEnter={() => onInspect(c)}
                  >
                    <div className="zone-card-art-wrap">
                      {activeTab === 'library' && <span className="zone-card-pos">#{pos}</span>}
                      {c.isCommander && <span className="zone-card-cmd-badge">👑</span>}
                      {(() => {
                        const zImg = getDisplayCardImg(c);
                        return zImg ? (
                          <img src={zImg} alt={c.name} draggable={false} />
                        ) : (
                          <div className="zone-card-fallback">
                            <strong>{c.name}</strong>
                            <span>{c.manaCost}</span>
                            <span>{c.typeLine}</span>
                          </div>
                        );
                      })()}
                    </div>
                    <div className="zone-card-name" title={c.name}>{c.name}</div>
                    <div className="zone-card-actions">
                      {canCastCmd && (
                        <button
                          type="button"
                          className="primary"
                          onClick={() => {
                            onDispatch({ type: 'CAST_SPELL', seatIdx: viewerSeat, cardId: c.id, autoTap: true });
                            onClose();
                          }}
                        >
                          👑 Cast{player && player.commanderTax > 0 ? ` (+${player.commanderTax})` : ''}
                        </button>
                      )}
                      {canCastFromExile && (
                        <button
                          type="button"
                          className="success"
                          onClick={() => {
                            onDispatch({ type: 'CAST_SPELL', seatIdx: viewerSeat, cardId: c.id, autoTap: true });
                            onClose();
                          }}
                        >
                          ✨ Cast
                        </button>
                      )}
                      {allowSandboxMoves && (
                        <>
                          {activeTab !== 'command' && (
                            <button type="button" className="primary" onClick={() => onDispatch({ type: 'CAST_SPELL', seatIdx, cardId: c.id, payMana: false })}>
                              Cast
                            </button>
                          )}
                          <button type="button" className="success" onClick={() => onDispatch({ type: 'MOVE_CARD', seatIdx, cardId: c.id, toZone: 'battlefield' })}>
                            BF
                          </button>
                          {activeTab !== 'hand' && (
                            <button type="button" onClick={() => onDispatch({ type: 'MOVE_CARD', seatIdx, cardId: c.id, toZone: 'hand' })}>
                              Hand
                            </button>
                          )}
                          {activeTab !== 'graveyard' && (
                            <button type="button" onClick={() => onDispatch({ type: 'MOVE_CARD', seatIdx, cardId: c.id, toZone: 'graveyard' })}>
                              GY
                            </button>
                          )}
                          {activeTab !== 'exile' && (
                            <button type="button" onClick={() => onDispatch({ type: 'MOVE_CARD', seatIdx, cardId: c.id, toZone: 'exile' })}>
                              Exile
                            </button>
                          )}
                          {activeTab !== 'library' && (
                            <button type="button" onClick={() => onDispatch({ type: 'MOVE_CARD', seatIdx, cardId: c.id, toZone: 'library', position: 'top' })}>
                              Top
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span style={{ fontSize: 11, color: 'var(--muted)', marginRight: 'auto' }}>
            Hover any card to inspect full Oracle text &amp; layers.
          </span>
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};

export const DeckbuilderModal: React.FC<{
  state: GameState;
  defaultSeat: number;
  onDispatch: (a: GameAction) => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}> = ({ state, defaultSeat, onDispatch, onToast, onClose }) => {
  const [browseFormat, setBrowseFormat] = useState<GameFormat>(state.format);
  const formatDecks = getMetaDecksForFormat(browseFormat);
  const rules = FORMAT_RULES[state.format];
  const browseRules = FORMAT_RULES[browseFormat];
  const [seatIdx, setSeatIdx] = useState(defaultSeat);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(formatDecks[0]?.id || '');
  const [text, setText] = useState<string>(() => formatDecks[0]?.decklist || SAMPLE_DECKS.MODERN_ANGELS);
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<LegalityReport | null>(null);

  const handleBrowseFormatChange = (nextFmt: GameFormat) => {
    setBrowseFormat(nextFmt);
    const nextDecks = getMetaDecksForFormat(nextFmt);
    if (nextDecks[0]) {
      setSelectedPresetId(nextDecks[0].id);
      setText(nextDecks[0].decklist);
      setReport(null);
    }
  };

  const importAndValidate = async (drawSeven: boolean) => {
    setLoading(true);
    try {
      const hasCmd =
        state.format !== 'SANDBOX'
          ? FORMAT_RULES[state.format].hasCommander
          : browseFormat !== 'SANDBOX' && FORMAT_RULES[browseFormat].hasCommander;
      const parsed = parseDecklistText(text, hasCmd);
      const { cards, legalityEntries, missing } = await fetchScryfallDeck(parsed);
      const leg = validateDeckLegality(state.format, legalityEntries);
      setReport(leg);
      const drawOpening = drawSeven && state.match.status === 'IN_GAME';
      onDispatch({ type: 'LOAD_DECK', seatIdx, cards, shuffle: true, startOpeningHand: drawOpening });
      onToast(`Loaded ${cards.length} cards to Seat ${seatIdx + 1}${missing.length ? ` (${missing.length} proxy)` : ''}.`);
      if (leg.valid || drawSeven) onClose();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 760 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>📚 Deckbuilder &amp; Top {browseRules.label} Meta Decks</h3>
          <button type="button" onClick={onClose}>&times;</button>
        </div>
        <div className="lobby-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div className="lobby-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <select value={seatIdx} onChange={e => setSeatIdx(Number(e.target.value))}>
              {state.players.map(p => (
                <option key={p.seatIdx} value={p.seatIdx}>Load into S{p.seatIdx + 1}: {p.name}</option>
              ))}
            </select>
            <select
              value={browseFormat}
              onChange={e => handleBrowseFormatChange(e.target.value as GameFormat)}
              title="Browse curated Top 5 meta decklists by format"
            >
              {(Object.keys(FORMAT_RULES) as GameFormat[]).map(fmt => (
                <option key={fmt} value={fmt}>
                  Presets: {FORMAT_RULES[fmt].label}
                </option>
              ))}
            </select>
          </div>
          <span className="badge accent">
            Table: {rules.label} &bull; {rules.exactDeckSize ? `${rules.exactDeckSize} cards` : `${rules.minDeckSize}+ cards`}
          </span>
        </div>

        {/* 5 Curated Top Meta Decklists for the Selected Preset Format */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase' }}>
            Top 5 {browseRules.label} Decklists
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {formatDecks.map(deck => (
              <button
                key={deck.id}
                type="button"
                className={selectedPresetId === deck.id ? 'active-pill' : ''}
                title={`${deck.name} — ${deck.archetype} (${deck.colors})`}
                onClick={() => {
                  setSelectedPresetId(deck.id);
                  setText(deck.decklist);
                  setReport(null);
                }}
              >
                {deck.name} <span style={{ opacity: 0.72, fontSize: 10 }}>({deck.colors})</span>
              </button>
            ))}
          </div>
        </div>

        <textarea
          rows={11}
          value={text}
          onChange={e => {
            setText(e.target.value);
            setSelectedPresetId('');
          }}
        />
        {report && (
          <div style={{ padding: 8, borderRadius: 8, background: report.valid ? 'rgba(6,78,59,0.45)' : 'rgba(127,29,29,0.45)', fontSize: 11.5 }}>
            <strong>{report.valid ? '✓ Legal' : '⚠️ Legality Warnings'}</strong> ({report.mainCount} main, {report.commanderCount} cmd)
            {report.errors.slice(0, 4).map((e, i) => <div key={i}>• {e}</div>)}
          </div>
        )}
        <div className="modal-foot">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="button" className="primary" disabled={loading} onClick={() => importAndValidate(true)}>
            {loading
              ? 'Fetching Scryfall...'
              : state.match.status === 'PRE_GAME'
                ? '📥 Load Deck'
                : state.match.status === 'BETWEEN_GAMES'
                  ? `Save Deck for Game ${state.match.gameNumber + 1}`
                  : 'Import & Opening Hand (7)'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const SandboxModal: React.FC<{
  state: GameState;
  seatIdx: number;
  onDispatch: (a: GameAction) => void;
  onLoadSnapshot: (s: GameState) => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}> = ({ state, seatIdx, onDispatch, onLoadSnapshot, onToast, onClose }) => {
  const [cardQuery, setCardQuery] = useState('Serra Angel');
  const [targetSeat, setTargetSeat] = useState(seatIdx);
  const [targetZone, setTargetZone] = useState<ZoneId>('battlefield');
  const [spawning, setSpawning] = useState(false);
  const [stateJson, setStateJson] = useState('');

  const spawnCard = async () => {
    if (!cardQuery.trim()) return;
    setSpawning(true);
    try {
      const tpl = await fetchScryfallCardByName(cardQuery);
      if (!tpl) {
        onToast(`Scryfall could not find "${cardQuery}".`);
        return;
      }
      onDispatch({ type: 'SPAWN_SANDBOX_CARD', seatIdx, targetSeat, zone: targetZone, card: tpl });
      onToast(`Spawned ${tpl.name} into S${targetSeat + 1} ${targetZone}.`);
    } finally {
      setSpawning(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>🧪 Custom Board-State Sandbox</h3>
          <button type="button" onClick={onClose}>&times;</button>
        </div>
        <div className="modal-body">
          <strong style={{ fontSize: 12 }}>Spawn Any Scryfall Card</strong>
          <div className="lobby-row">
            <input style={{ flex: 1 }} value={cardQuery} onChange={e => setCardQuery(e.target.value)} placeholder="Card name (e.g. Blood Moon, Doubling Season)..." />
            <select value={targetSeat} onChange={e => setTargetSeat(Number(e.target.value))}>
              {state.players.map(p => <option key={p.seatIdx} value={p.seatIdx}>S{p.seatIdx + 1}</option>)}
            </select>
            <select value={targetZone} onChange={e => setTargetZone(e.target.value as ZoneId)}>
              <option value="battlefield">Battlefield</option>
              <option value="hand">Hand</option>
              <option value="graveyard">Graveyard</option>
              <option value="exile">Exile</option>
              <option value="library">Library</option>
            </select>
            <button type="button" className="primary" disabled={spawning} onClick={spawnCard}>
              {spawning ? '...' : 'Spawn'}
            </button>
          </div>

          <strong style={{ fontSize: 12, marginTop: 8 }}>Save / Load Exact Deterministic State JSON</strong>
          <div className="lobby-row">
            <button
              type="button"
              onClick={() => {
                const json = JSON.stringify(state);
                setStateJson(json);
                navigator.clipboard?.writeText(json);
                onToast('Exported & copied deterministic GameState JSON.');
              }}
            >
              Export Current State
            </button>
            <button
              type="button"
              className="success"
              onClick={() => {
                try {
                  const parsed = JSON.parse(stateJson);
                  if (parsed && parsed.version === 2) {
                    onLoadSnapshot(parsed);
                    onClose();
                  } else {
                    onToast('Invalid GameState v2 JSON.');
                  }
                } catch {
                  onToast('Could not parse JSON.');
                }
              }}
            >
              Load State JSON
            </button>
          </div>
          <textarea rows={5} value={stateJson} onChange={e => setStateJson(e.target.value)} placeholder="Paste exported GameState JSON here to reproduce any board state..." />
        </div>
        <div className="modal-foot">
          <button type="button" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
};

export const BugReporterModal: React.FC<{
  state: GameState;
  flaggedCard?: CardObject;
  replayBundle: { initialState: GameState | null; actions: GameAction[] };
  onToast: (msg: string) => void;
  onClose: () => void;
}> = ({ state, flaggedCard, replayBundle, onToast, onClose }) => {
  const [notes, setNotes] = useState('');
  const activeFlaggedFace = flaggedCard?.faces?.[flaggedCard.activeFaceIndex || 0];
  const bundle = {
    engineVersion: 'v2.7',
    reportedAt: new Date().toISOString(),
    notes,
    flaggedCard: flaggedCard
      ? {
          name: flaggedCard.name,
          activeFaceIndex: flaggedCard.activeFaceIndex || 0,
          activeFaceName: activeFlaggedFace?.name || flaggedCard.name,
          activeFaceTypeLine: activeFlaggedFace?.typeLine || flaggedCard.typeLine,
          oracleText: flaggedCard.oracleText,
          compiledDSL: compileCardDSL(flaggedCard)
        }
      : null,
    seq: state.seq,
    step: state.step,
    activeEffects: state.derived.activeEffects,
    activeReplacements: state.derived.activeReplacements,
    recentLog: state.log.slice(-25),
    replayBundle
  };
  const jsonText = JSON.stringify(bundle, null, 2);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>🐛 Visual Bug / Missing-Card Reporter</h3>
          <button type="button" onClick={onClose}>&times;</button>
        </div>
        <div className="modal-body">
          <p style={{ fontSize: 11.5, color: 'var(--muted)', margin: 0 }}>
            Automatically captures the exact deterministic <code>GameState</code>, action replay log, active CR 613/614 effects, and compiled <code>CardDSL</code>{flaggedCard ? ` for ${flaggedCard.name}` : ''}.
          </p>
          <input
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="Describe what happened vs what should have happened..."
          />
          <textarea rows={9} readOnly value={jsonText} style={{ fontFamily: 'monospace', fontSize: 10.5 }} />
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="primary"
            onClick={() => {
              navigator.clipboard?.writeText(jsonText);
              onToast('Copied full deterministic bug report JSON to clipboard.');
            }}
          >
            Copy Bug Bundle JSON
          </button>
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};

export const ScrySurveilModal: React.FC<{
  state: GameState;
  prompt: Extract<EnginePrompt, { kind: 'SCRY_SURVEIL' }>;
  onDispatch: (a: GameAction) => void;
  onInspect: (c: CardObject) => void;
  onClose: () => void;
}> = ({ state, prompt, onDispatch, onInspect, onClose }) => {
  const [destById, setDestById] = useState<Record<string, 'top' | 'bottom' | 'graveyard'>>(() => {
    const init: Record<string, 'top' | 'bottom' | 'graveyard'> = {};
    for (const id of prompt.cardIds) init[id] = 'top';
    return init;
  });

  const isSurveil = prompt.mode === 'surveil';
  const cards = prompt.cardIds.map(id => state.cards[id]).filter(Boolean);

  const confirm = (shuffleAfter = false) => {
    const topIds: string[] = [];
    const bottomIds: string[] = [];
    const graveyardIds: string[] = [];
    for (const id of prompt.cardIds) {
      const dest = destById[id] || 'top';
      if (dest === 'top') topIds.push(id);
      else if (dest === 'bottom') bottomIds.push(id);
      else graveyardIds.push(id);
    }
    onDispatch({
      type: 'RESOLVE_SCRY_SURVEIL',
      seatIdx: prompt.seatIdx,
      promptId: prompt.id,
      topIds,
      bottomIds,
      graveyardIds,
      shuffleAfter
    });
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 640 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>🔮 {isSurveil ? 'Surveil' : 'Scry'} {prompt.cardIds.length} &mdash; {prompt.sourceName}</h3>
          <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
        </div>
        <div className="modal-body">
          <p style={{ fontSize: 11.5, color: 'var(--muted)', margin: 0 }}>
            Choose where to place each looked-at card{prompt.thenDraw ? ` (you will then draw ${prompt.thenDraw} card${prompt.thenDraw > 1 ? 's' : ''})` : ''}:
          </p>
          <div className="scry-grid">
            {cards.map(c => {
              const dest = destById[c.id] || 'top';
              return (
                <div key={c.id} className="scry-card-item" onMouseEnter={() => onInspect(c)}>
                  {(() => {
                    const sImg = getDisplayCardImg(c);
                    return sImg ? (
                      <img className="scry-art" src={sImg} alt={c.name} />
                    ) : (
                      <div className="scry-art-fallback">
                        <strong>{c.name}</strong>
                        <span>{c.manaCost}</span>
                        <span style={{ fontSize: 10, color: 'var(--muted)' }}>{c.typeLine}</span>
                      </div>
                    );
                  })()}
                  <div style={{ fontWeight: 700, fontSize: 12, textAlign: 'center' }}>{c.name}</div>
                  <div className="lobby-row" style={{ justifyContent: 'center' }}>
                    <button
                      type="button"
                      className={dest === 'top' ? 'primary' : ''}
                      onClick={() => setDestById(prev => ({ ...prev, [c.id]: 'top' }))}
                    >
                      ⬆ Top
                    </button>
                    <button
                      type="button"
                      className={dest === 'bottom' ? 'warn' : ''}
                      onClick={() => setDestById(prev => ({ ...prev, [c.id]: 'bottom' }))}
                    >
                      ⬇ Bottom
                    </button>
                    {isSurveil && (
                      <button
                        type="button"
                        className={dest === 'graveyard' ? 'danger' : ''}
                        onClick={() => setDestById(prev => ({ ...prev, [c.id]: 'graveyard' }))}
                      >
                        ☠ GY
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="modal-foot">
          {prompt.allowShuffle && (
            <button type="button" className="warn" onClick={() => confirm(true)}>
              🔀 Shuffle Library{prompt.thenDraw ? ` & Draw ${prompt.thenDraw}` : ''}
            </button>
          )}
          <button type="button" className="success" onClick={() => confirm(false)}>
            Confirm {isSurveil ? 'Surveil' : 'Scry'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const TutorLibraryModal: React.FC<{
  state: GameState;
  prompt: Extract<EnginePrompt, { kind: 'TUTOR_LIBRARY' }>;
  onDispatch: (a: GameAction) => void;
  onInspect: (c: CardObject) => void;
  onClose: () => void;
}> = ({ state, prompt, onDispatch, onInspect, onClose }) => {
  const [query, setQuery] = useState('');
  const [matchesOnly, setMatchesOnly] = useState(false);

  const player = state.players[prompt.seatIdx];
  const isTopN = Boolean(prompt.sourceTopCardIds && prompt.sourceTopCardIds.length > 0);
  const eligibleSet = new Set(prompt.cardIds);

  // Full library search (e.g., fetchlands, tutors) displays the ENTIRE library with legal matches pinned first.
  // Top-N looks (e.g., Winota, Ancient Stirrings) display all looked-at top-N cards with legal matches pinned first.
  const allScopeIds = isTopN
    ? prompt.sourceTopCardIds!
    : [...(player?.zones.library || [])].reverse();

  const matchesSearch = (c: CardObject) =>
    !query.trim() ||
    c.name.toLowerCase().includes(query.toLowerCase()) ||
    c.typeLine.toLowerCase().includes(query.toLowerCase()) ||
    c.oracleText.toLowerCase().includes(query.toLowerCase());

  const eligibleCards = prompt.cardIds
    .map(id => state.cards[id])
    .filter((c): c is CardObject => Boolean(c) && matchesSearch(c));

  const otherCards = allScopeIds
    .filter(id => !eligibleSet.has(id))
    .map(id => state.cards[id])
    .filter((c): c is CardObject => Boolean(c) && matchesSearch(c));

  const pick = (choiceId: string) => {
    onDispatch({
      type: 'RESOLVE_PROMPT',
      seatIdx: prompt.seatIdx,
      promptId: prompt.id,
      choice: choiceId
    });
  };

  const destLabel =
    prompt.destination === 'battlefield'
      ? prompt.attacking
        ? 'Battlefield (Tapped & Attacking)'
        : prompt.tapped
        ? 'Battlefield (Tapped)'
        : 'Battlefield'
      : 'Hand';

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 860 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>
            🗺️ {isTopN ? `Look at Top ${allScopeIds.length}` : `Search Library (${allScopeIds.length} cards)`} &mdash; {prompt.sourceName}
          </h3>
          <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
        </div>
        <div className="lobby-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
            Destination: <strong style={{ color: '#f8fafc' }}>{destLabel}</strong>
            {prompt.filterSubtypes?.length ? ` • Legal Targets: ${prompt.filterSubtypes.join(' / ')}` : ''}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="badge live">{eligibleCards.length} legal match{eligibleCards.length === 1 ? '' : 'es'}</span>
            {!isTopN && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--muted)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={matchesOnly}
                  onChange={e => setMatchesOnly(e.target.checked)}
                />
                Matches Only
              </label>
            )}
          </div>
        </div>
        <input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Filter library cards by name, type, or text..."
          autoFocus
        />
        <div className="modal-body" style={{ maxHeight: '58vh', overflowY: 'auto' }}>
          <div className="tutor-section-label is-eligible">
            ✅ Legal Matches ({eligibleCards.length}) — Click to put into {destLabel}
          </div>
          {eligibleCards.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'center', margin: '8px 0 12px' }}>
              No legal matching cards{query.trim() ? ' match your filter' : isTopN ? ' in the looked-at cards' : ' remaining in library'}.
            </p>
          ) : (
            <div className="zone-card-grid">
              {eligibleCards.map(c => {
                const img = getDisplayCardImg(c);
                return (
                  <div
                    key={c.id}
                    className="zone-card-item is-castable"
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => onInspect(c)}
                    onClick={() => pick(c.id)}
                  >
                    <div className="zone-card-art-wrap">
                      {img ? (
                        <img src={img} alt={c.name} loading="lazy" />
                      ) : (
                        <div className="zone-card-fallback">
                          <strong>{c.name}</strong>
                          <span>{c.manaCost}</span>
                          <span>{c.typeLine}</span>
                        </div>
                      )}
                      <span className="zone-card-pos" style={{ borderColor: 'rgba(52, 211, 153, 0.8)', color: '#a7f3d0' }}>
                        ✓ Legal
                      </span>
                    </div>
                    <div className="zone-card-name" title={`${c.name} — ${c.typeLine}`}>{c.name}</div>
                    <div className="zone-card-actions">
                      <button
                        type="button"
                        className="success"
                        onClick={e => {
                          e.stopPropagation();
                          pick(c.id);
                        }}
                      >
                        Put to {prompt.destination === 'battlefield' ? 'Battlefield' : 'Hand'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!matchesOnly && otherCards.length > 0 && (
            <>
              <div className="tutor-section-label">
                📚 {isTopN ? `Other Looked-At Cards (${otherCards.length} — Rest go to Bottom)` : `Other Cards in Library (${otherCards.length} — View Only)`}
              </div>
              <div className="zone-card-grid">
                {otherCards.map(c => {
                  const img = getDisplayCardImg(c);
                  return (
                    <div
                      key={c.id}
                      className="zone-card-item is-view-only"
                      onMouseEnter={() => onInspect(c)}
                    >
                      <div className="zone-card-art-wrap">
                        {img ? (
                          <img src={img} alt={c.name} loading="lazy" />
                        ) : (
                          <div className="zone-card-fallback">
                            <strong>{c.name}</strong>
                            <span>{c.manaCost}</span>
                            <span>{c.typeLine}</span>
                          </div>
                        )}
                      </div>
                      <div className="zone-card-name" title={`${c.name} — ${c.typeLine}`}>{c.name}</div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" onClick={() => pick('NONE')}>
            {isTopN ? 'Decline (Put All on Bottom)' : 'Fail to Find (Shuffle)'}
          </button>
        </div>
      </div>
    </div>
  );
};

export const ModalSpellPickerModal: React.FC<{
  state: GameState;
  seatIdx: number;
  card: CardObject;
  options: ModalSpellOption[];
  onPickMode: (modeIdx: number) => void;
  onClose: () => void;
}> = ({ state, seatIdx, card, options, onPickMode, onClose }) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>✨ Choose Mode &mdash; {card.name} {card.manaCost}</h3>
          <button type="button" onClick={onClose}>&times;</button>
        </div>
        <div className="modal-body">
          {options.map(opt => {
            const targets = opt.targetRequirement
              ? getLegalTargetsForRequirement(state, seatIdx, opt.targetRequirement)
              : null;
            const hasTargets = targets === null || targets.length > 0;
            return (
              <button
                key={opt.idx}
                type="button"
                className={hasTargets ? 'modal-option-btn' : 'modal-option-btn is-disabled'}
                disabled={!hasTargets}
                onClick={() => onPickMode(opt.idx)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                  <strong>Mode {opt.idx + 1}</strong>
                  {targets !== null && (
                    <span className="badge">{targets.length} target{targets.length === 1 ? '' : 's'}</span>
                  )}
                </div>
                <span style={{ fontSize: 12, color: '#e2e8f0', textAlign: 'left' }}>{opt.label}</span>
              </button>
            );
          })}
        </div>
        <div className="modal-foot">
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
};

interface QuickTokenPreset {
  name: string;
  typeLine: string;
  power?: string;
  toughness?: string;
  colors?: Color[];
  keywords?: string[];
  oracleText?: string;
}

const COMMON_TOKEN_PRESETS: QuickTokenPreset[] = [
  { name: 'Treasure', typeLine: 'Token Artifact — Treasure', oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.' },
  { name: 'Gold', typeLine: 'Token Artifact — Gold', oracleText: 'Sacrifice this artifact: Add one mana of any color.' },
  { name: 'Powerstone', typeLine: 'Token Artifact — Powerstone', oracleText: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell." },
  { name: 'Clue', typeLine: 'Token Artifact — Clue', oracleText: '{2}, Sacrifice this artifact: Draw a card.' },
  { name: 'Food', typeLine: 'Token Artifact — Food', oracleText: '{2}, {T}, Sacrifice this artifact: You gain 3 life.' },
  { name: 'Soldier', typeLine: 'Token Creature — Soldier', power: '1', toughness: '1', colors: ['W'] },
  { name: 'Goblin', typeLine: 'Token Creature — Goblin', power: '1', toughness: '1', colors: ['R'] },
  { name: 'Zombie', typeLine: 'Token Creature — Zombie', power: '2', toughness: '2', colors: ['B'] },
  { name: 'Spirit', typeLine: 'Token Creature — Spirit', power: '1', toughness: '1', colors: ['W'], keywords: ['Flying'], oracleText: 'Flying' },
  { name: 'Angel', typeLine: 'Token Creature — Angel', power: '4', toughness: '4', colors: ['W'], keywords: ['Flying'], oracleText: 'Flying' },
  { name: 'Beast', typeLine: 'Token Creature — Beast', power: '3', toughness: '3', colors: ['G'] },
  { name: 'Thopter', typeLine: 'Token Artifact Creature — Thopter', power: '1', toughness: '1', keywords: ['Flying'], oracleText: 'Flying' },
  { name: 'Elf Warrior', typeLine: 'Token Creature — Elf Warrior', power: '1', toughness: '1', colors: ['G'] },
  { name: 'Saproling', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1', colors: ['G'] }
];

export const TokenCreatorModal: React.FC<{
  state: GameState;
  defaultSeat: number;
  onDispatch: (a: GameAction) => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}> = ({ state, defaultSeat, onDispatch, onToast, onClose }) => {
  const [targetSeat, setTargetSeat] = useState(defaultSeat);
  const [count, setCount] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<ScryfallTokenResult[]>([]);
  const [searchedOnce, setSearchedOnce] = useState(false);

  // Custom token fields
  const [customName, setCustomName] = useState('Token');
  const [customType, setCustomType] = useState('Token Creature');
  const [customPower, setCustomPower] = useState('2');
  const [customToughness, setCustomToughness] = useState('2');
  const [customKeywords, setCustomKeywords] = useState('');
  const [customOracle, setCustomOracle] = useState('');
  const [customColors, setCustomColors] = useState<Color[]>([]);

  const safeQty = Math.max(1, Math.floor(Number(count) || 1));

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSearching(true);
    setSearchedOnce(true);
    try {
      const found = await searchScryfallTokens(searchQuery);
      setResults(found);
    } finally {
      setSearching(false);
    }
  };

  const spawnToken = (tok: {
    name: string;
    typeLine: string;
    power?: string;
    toughness?: string;
    colors?: Color[];
    keywords?: string[];
    oracleText?: string;
    img?: string;
  }) => {
    onDispatch({
      type: 'CREATE_TOKEN',
      seatIdx: targetSeat,
      name: tok.name || 'Token',
      typeLine: tok.typeLine || 'Token Creature',
      power: tok.power,
      toughness: tok.toughness,
      colors: tok.colors,
      keywords: tok.keywords,
      oracleText: tok.oracleText,
      img: tok.img,
      count: safeQty
    });
    onToast(`Created ${safeQty}× ${tok.name} token(s) for S${targetSeat + 1}.`);
    onClose();
  };

  const toggleColor = (col: Color) => {
    setCustomColors(prev => (prev.includes(col) ? prev.filter(c => c !== col) : [...prev, col]));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 740 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>🪙 Create Token &mdash; Scryfall Token Search &amp; Custom Builder</h3>
          <button type="button" onClick={onClose}>&times;</button>
        </div>

        {/* Quantity & Target Seat Strip */}
        <div className="lobby-row" style={{ justifyContent: 'space-between' }}>
          <div className="lobby-row">
            <label style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              Quantity:
              <input
                type="number"
                min={1}
                style={{ width: 68, marginLeft: 6 }}
                value={count}
                onChange={e => setCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
              />
            </label>
            {[1, 2, 5, 10, 20].map(q => (
              <button key={q} type="button" className={safeQty === q ? 'active-pill' : ''} onClick={() => setCount(q)}>
                &times;{q}
              </button>
            ))}
          </div>
          <select value={targetSeat} onChange={e => setTargetSeat(Number(e.target.value))}>
            {state.players.map(p => (
              <option key={p.seatIdx} value={p.seatIdx}>For S{p.seatIdx + 1}: {p.name}</option>
            ))}
          </select>
        </div>

        <div className="modal-body">
          {/* 1. Scryfall Live Token Search */}
          <form className="lobby-row" onSubmit={runSearch}>
            <input
              style={{ flex: 1 }}
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search any official MTG token on Scryfall (e.g. Treasure, Goblin, Angel, Eldrazi, Construct, Marit Lage)..."
              autoFocus
            />
            <button type="submit" className="primary" disabled={searching}>
              {searching ? 'Searching...' : '🔍 Search Tokens'}
            </button>
          </form>

          {searchedOnce && (
            results.length === 0 ? (
              <p style={{ fontSize: 11.5, color: 'var(--muted)', margin: '2px 0' }}>
                No official Scryfall tokens matched "{searchQuery}". Try another term or use the Custom Builder below.
              </p>
            ) : (
              <div className="token-results-grid">
                {results.map(tok => (
                  <button
                    key={tok.id}
                    type="button"
                    className="token-result-card"
                    onClick={() => spawnToken(tok)}
                    title={`Create ${safeQty}× ${tok.name} (${tok.typeLine})`}
                  >
                    {tok.img ? (
                      <img src={tok.img} alt={tok.name} />
                    ) : (
                      <div className="token-result-fallback">{tok.name}</div>
                    )}
                    <div className="token-result-meta">
                      <strong>{tok.name}</strong>
                      <span>
                        {tok.power !== '' && tok.toughness !== '' ? `${tok.power}/${tok.toughness} • ` : ''}
                        {tok.setCode}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )
          )}

          {/* 2. Quick Common Token Presets */}
          <div>
            <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--muted)', marginBottom: 5, textTransform: 'uppercase' }}>
              Quick Common Tokens (1-Click Create &times;{safeQty})
            </div>
            <div className="lobby-row">
              {COMMON_TOKEN_PRESETS.map(p => (
                <button key={p.name} type="button" onClick={() => spawnToken(p)}>
                  {p.name}{p.power ? ` ${p.power}/${p.toughness}` : ''}
                </button>
              ))}
            </div>
          </div>

          {/* 3. Custom Token Builder */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--muted)', marginBottom: 6, textTransform: 'uppercase' }}>
              Custom Token Builder
            </div>
            <div className="lobby-row">
              <input style={{ flex: 1, minWidth: 120 }} value={customName} onChange={e => setCustomName(e.target.value)} placeholder="Token name" />
              <input style={{ flex: 1.2, minWidth: 150 }} value={customType} onChange={e => setCustomType(e.target.value)} placeholder="Type line (e.g. Token Creature — Dragon)" />
              <input style={{ width: 52 }} value={customPower} onChange={e => setCustomPower(e.target.value)} placeholder="Pow" title="Power (leave blank for noncreature)" />
              <span style={{ color: 'var(--muted)' }}>/</span>
              <input style={{ width: 52 }} value={customToughness} onChange={e => setCustomToughness(e.target.value)} placeholder="Tgh" title="Toughness (leave blank for noncreature)" />
            </div>
            <div className="lobby-row" style={{ marginTop: 6 }}>
              <input style={{ flex: 1 }} value={customKeywords} onChange={e => setCustomKeywords(e.target.value)} placeholder="Keywords (e.g. Flying, Vigilance, Lifelink)" />
              <input style={{ flex: 1.2 }} value={customOracle} onChange={e => setCustomOracle(e.target.value)} placeholder="Oracle text (optional)" />
            </div>
            <div className="lobby-row" style={{ marginTop: 6, justifyContent: 'space-between' }}>
              <div className="lobby-row">
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>Colors:</span>
                {(['W', 'U', 'B', 'R', 'G'] as Color[]).map(col => (
                  <button
                    key={col}
                    type="button"
                    className={customColors.includes(col) ? 'active-pill' : ''}
                    onClick={() => toggleColor(col)}
                  >
                    {col}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="success"
                onClick={() =>
                  spawnToken({
                    name: customName.trim() || 'Token',
                    typeLine: customType.trim() || 'Token Creature',
                    power: customPower.trim(),
                    toughness: customToughness.trim(),
                    colors: customColors,
                    keywords: customKeywords.split(',').map(k => k.trim()).filter(Boolean),
                    oracleText: customOracle.trim()
                  })
                }
              >
                Create &times;{safeQty} Custom Token
              </button>
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};

export const OpeningHandModal: React.FC<{
  state: GameState;
  prompt: Extract<EnginePrompt, { kind: 'MULLIGAN_DECISION' }>;
  onDispatch: (a: GameAction) => void;
  onInspect: (c: CardObject) => void;
  onClose: () => void;
}> = ({ state, prompt, onDispatch, onInspect, onClose }) => {
  const [selectingBottom, setSelectingBottom] = useState<boolean>(prompt.phase === 'bottom');
  const [selectedBottomIds, setSelectedBottomIds] = useState<string[]>([]);

  const player = state.players[prompt.seatIdx];
  const rules = FORMAT_RULES[state.format];
  const handCards = (player?.zones.hand || []).map(id => state.cards[id]).filter(Boolean);
  const landCount = handCards.filter(c => /\bland\b/i.test(c.typeLine)).length;
  const spellCount = handCards.length - landCount;

  const requiredBottom = Math.min(handCards.length, prompt.cardsToBottom);
  const keepSize = Math.max(0, handCards.length - requiredBottom);
  const nextMulliganNum = prompt.mulligansTaken + 1;
  const nextIsFree = nextMulliganNum <= prompt.freeMulligans;
  const nextBottomCount = Math.min(7, Math.max(0, nextMulliganNum - prompt.freeMulligans));
  const canMulliganAgain = prompt.mulligansTaken < 7 + prompt.freeMulligans && (player?.zones.library.length || 0) + handCards.length > 0;

  const toggleBottomCard = (cid: string) => {
    if (!selectingBottom) return;
    setSelectedBottomIds(prev => {
      if (prev.includes(cid)) return prev.filter(id => id !== cid);
      if (prev.length >= requiredBottom) {
        return [...prev.slice(1), cid];
      }
      return [...prev, cid];
    });
  };

  const handleMulligan = () => {
    setSelectingBottom(false);
    setSelectedBottomIds([]);
    onDispatch({ type: 'TAKE_MULLIGAN', seatIdx: prompt.seatIdx, promptId: prompt.id });
  };

  const handleKeepClick = () => {
    if (requiredBottom === 0) {
      onDispatch({ type: 'KEEP_OPENING_HAND', seatIdx: prompt.seatIdx, promptId: prompt.id, bottomCardIds: [] });
      return;
    }
    setSelectedBottomIds([]);
    setSelectingBottom(true);
  };

  const handleConfirmBottom = () => {
    if (selectedBottomIds.length !== requiredBottom) return;
    onDispatch({
      type: 'KEEP_OPENING_HAND',
      seatIdx: prompt.seatIdx,
      promptId: prompt.id,
      bottomCardIds: selectedBottomIds
    });
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 880 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>
            🎴 Opening Hand &mdash; {player?.name || `Seat ${prompt.seatIdx + 1}`}
            {prompt.mulligansTaken > 0 ? ` (Mulligan #${prompt.mulligansTaken})` : ''}
          </h3>
          <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
        </div>

        {/* Format Mulligan Rule Banner */}
        <div className="opening-rule-banner">
          <div className="lobby-row">
            <span className="badge accent">{rules.label}</span>
            {state.players.length > 1 && (
              <span className={`badge ${state.match.startingSeat === prompt.seatIdx ? 'live' : 'warn'}`}>
                {state.match.startingSeat === prompt.seatIdx
                  ? '⚡ On the Play (You Go First)'
                  : `🃏 On the Draw (${state.players[state.match.startingSeat]?.name || `Seat ${state.match.startingSeat + 1}`} Goes First)`}
              </span>
            )}
            <span className="badge">{landCount} Land{landCount === 1 ? '' : 's'} &bull; {spellCount} Spell{spellCount === 1 ? '' : 's'}</span>
            {prompt.freeMulligans > 0 ? (
              <span className="badge live">
                {prompt.mulligansTaken < prompt.freeMulligans
                  ? '1st Mulligan FREE (Multiplayer)'
                  : 'Free Mulligan Used'}
              </span>
            ) : (
              <span className="badge">London Mulligan (0 Free)</span>
            )}
          </div>
          <div style={{ fontSize: 11.5, color: '#fde68a', fontWeight: 700 }}>
            {selectingBottom
              ? `Select ${requiredBottom} card${requiredBottom === 1 ? '' : 's'} to put on the bottom of your library (${selectedBottomIds.length}/${requiredBottom} selected)`
              : requiredBottom === 0
              ? `Keep all ${handCards.length} cards (0 to bottom)`
              : `Keeping requires putting ${requiredBottom} card${requiredBottom === 1 ? '' : 's'} on the bottom of your library (keep ${keepSize})`}
          </div>
        </div>

        <div className="modal-body">
          <div className="opening-hand-grid">
            {handCards.map(c => {
              const selIdx = selectedBottomIds.indexOf(c.id);
              const isSelected = selIdx !== -1;
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`opening-hand-card ${selectingBottom ? 'is-pickable' : ''} ${isSelected ? 'is-selected-bottom' : ''}`}
                  onMouseEnter={() => onInspect(c)}
                  onClick={() => toggleBottomCard(c.id)}
                >
                  {isSelected && (
                    <span className="opening-bottom-badge">⬇ Bottom #{selIdx + 1}</span>
                  )}
                  {(() => {
                    const mImg = getDisplayCardImg(c);
                    return mImg ? (
                      <img src={mImg} alt={c.name} />
                    ) : (
                      <div className="opening-hand-fallback">
                        <strong>{c.name}</strong>
                        <span>{c.manaCost}</span>
                        <span style={{ fontSize: 9.5, color: 'var(--muted)' }}>{c.typeLine}</span>
                      </div>
                    );
                  })()}
                  <div className="opening-hand-name">{c.name}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="modal-foot" style={{ justifyContent: 'space-between' }}>
          {!selectingBottom ? (
            <>
              <button
                type="button"
                className="warn"
                disabled={!canMulliganAgain}
                onClick={handleMulligan}
              >
                🔀 Mulligan to 7 {nextIsFree ? '(FREE!)' : `(Bottom ${nextBottomCount})`}
              </button>
              <button type="button" className="success" onClick={handleKeepClick}>
                ✅ Keep Hand {requiredBottom > 0 ? `(Choose ${requiredBottom} to Bottom)` : `(${keepSize} Cards)`}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setSelectingBottom(false);
                  setSelectedBottomIds([]);
                }}
              >
                &larr; Back
              </button>
              <button
                type="button"
                className="success"
                disabled={selectedBottomIds.length !== requiredBottom}
                onClick={handleConfirmBottom}
              >
                ✅ Confirm Keep {keepSize} (Bottom {selectedBottomIds.length}/{requiredBottom})
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export const HandChoiceModal: React.FC<{
  state: GameState;
  prompt: Extract<EnginePrompt, { kind: 'HAND_CHOICE' }>;
  onDispatch: (a: GameAction) => void;
  onInspect: (c: CardObject) => void;
  onClose: () => void;
}> = ({ state, prompt, onDispatch, onInspect, onClose }) => {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const player = state.players[prompt.seatIdx];
  const handCards = (player?.zones.hand || []).map(id => state.cards[id]).filter(Boolean);
  const required = Math.min(handCards.length, prompt.count);

  const meta =
    prompt.actionKind === 'put_top'
      ? {
          icon: '📚',
          title: `Put ${required} Card${required === 1 ? '' : 's'} on Top of Library`,
          hint: 'Click cards in order — #1 will be on the very top (your next draw), #2 right underneath.',
          badge: (n: number) => `⬆ Top #${n}`,
          btn: `Put ${selectedIds.length}/${required} on Top`
        }
      : prompt.actionKind === 'put_bottom'
      ? {
          icon: '⬇️',
          title: `Put ${required} Card${required === 1 ? '' : 's'} on Bottom of Library`,
          hint: 'Select cards from your hand to place on the bottom of your library.',
          badge: (n: number) => `⬇ Bottom #${n}`,
          btn: `Put ${selectedIds.length}/${required} on Bottom`
        }
      : prompt.actionKind === 'discard'
      ? {
          icon: '☠️',
          title: prompt.upTo
            ? `Discard Up to ${required} Card${required === 1 ? '' : 's'}`
            : `Discard ${required} Card${required === 1 ? '' : 's'}`,
          hint: prompt.drawEqualToDiscarded
            ? `Select 0–${required} card(s) to discard; you will draw that many cards.`
            : 'Select cards from your hand to discard to your graveyard.',
          badge: (n: number) => `☠ Discard #${n}`,
          btn: `Discard ${selectedIds.length}${prompt.upTo ? ` (max ${required})` : `/${required}`}`
        }
      : {
          icon: '🚫',
          title: `Exile ${required} Card${required === 1 ? '' : 's'} from Hand`,
          hint: 'Select cards from your hand to exile.',
          badge: (n: number) => `🚫 Exile #${n}`,
          btn: `Exile ${selectedIds.length}/${required}`
        };

  const toggleCard = (cid: string) => {
    setSelectedIds(prev => {
      if (prev.includes(cid)) return prev.filter(id => id !== cid);
      if (prev.length >= required) return [...prev.slice(1), cid];
      return [...prev, cid];
    });
  };

  const canSubmit = prompt.upTo
    ? selectedIds.length <= required
    : selectedIds.length === required;

  const confirm = () => {
    if (!canSubmit) return;
    onDispatch({
      type: 'RESOLVE_HAND_CHOICE',
      seatIdx: prompt.seatIdx,
      promptId: prompt.id,
      cardIds: selectedIds
    });
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 860 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{meta.icon} {meta.title} &mdash; {prompt.sourceName}</h3>
          <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
        </div>
        <div className="opening-rule-banner">
          <div style={{ fontSize: 12, color: '#fde68a', fontWeight: 700 }}>
            {meta.hint} ({selectedIds.length}/{required} selected)
          </div>
        </div>
        <div className="modal-body">
          <div className="opening-hand-grid">
            {handCards.map(c => {
              const selIdx = selectedIds.indexOf(c.id);
              const isSel = selIdx !== -1;
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`opening-hand-card is-pickable ${isSel ? 'is-selected-bottom' : ''}`}
                  onMouseEnter={() => onInspect(c)}
                  onClick={() => toggleCard(c.id)}
                >
                  {isSel && <span className="opening-bottom-badge">{meta.badge(selIdx + 1)}</span>}
                  {(() => {
                    const mImg = getDisplayCardImg(c);
                    return mImg ? (
                      <img src={mImg} alt={c.name} />
                    ) : (
                      <div className="opening-hand-fallback">
                        <strong>{c.name}</strong>
                        <span>{c.manaCost}</span>
                        <span style={{ fontSize: 9.5, color: 'var(--muted)' }}>{c.typeLine}</span>
                      </div>
                    );
                  })()}
                  <div className="opening-hand-name">{c.name}</div>
                </button>
              );
            })}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="success" disabled={!canSubmit} onClick={confirm}>
            ✅ Confirm {meta.btn}
          </button>
        </div>
      </div>
    </div>
  );
};

const KeepPerTypeModal: React.FC<{
  state: GameState;
  prompt: Extract<EnginePrompt, { kind: 'KEEP_PER_TYPE_CHOICE' }>;
  onDispatch: (a: GameAction) => void;
  onClose: () => void;
}> = ({ state, prompt, onDispatch, onClose }) => {
  // Initialize defaults preferring distinct permanents when a multi-type card (e.g. Artifact Creature) appears in multiple buckets
  const initPicks = (() => {
    const used = new Set<string>();
    const pick = (ids: string[]) => {
      const choice = ids.find(id => !used.has(id)) || ids[0] || '';
      if (choice) used.add(choice);
      return choice;
    };
    const pw = pick(prompt.planeswalkerIds);
    const cre = pick(prompt.creatureIds);
    const art = pick(prompt.artifactIds);
    const ench = pick(prompt.enchantmentIds);
    return { art, cre, ench, pw };
  })();
  const [keepArt, setKeepArt] = useState<string>(initPicks.art);
  const [keepCre, setKeepCre] = useState<string>(initPicks.cre);
  const [keepEnch, setKeepEnch] = useState<string>(initPicks.ench);
  const [keepPw, setKeepPw] = useState<string>(initPicks.pw);

  const chosen = Array.from(new Set([keepArt, keepCre, keepEnch, keepPw].filter(Boolean)));
  const sacCount = prompt.allNonlandIds.filter(cid => !chosen.includes(cid)).length;

  const renderBucket = (label: string, ids: string[], value: string, onChange: (v: string) => void) => {
    if (ids.length === 0) return null;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: '#93c5fd' }}>Keep 1 {label}:</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {ids.map(cid => {
            const c = state.cards[cid];
            const d = state.derived.byCardId[cid];
            if (!c) return null;
            const active = value === cid;
            return (
              <button
                key={cid}
                type="button"
                className={active ? 'primary' : ''}
                onClick={() => onChange(cid)}
              >
                {active ? '✓ ' : ''}{d?.name || c.name}
                {d?.hasPT ? ` (${d.power}/${d.toughness})` : d?.isPlaneswalker ? ` (♦${d.loyalty})` : ''}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>⚖️ Keep 1 Per Type &mdash; {prompt.sourceName}</h3>
          <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 12.5, color: '#e2e8f0', lineHeight: 1.5 }}>
            Choose an artifact, a creature, an enchantment, and a planeswalker from among the nonland permanents you control. The remaining {sacCount} nonland permanent(s) will be sacrificed.
          </div>
          {renderBucket('Artifact', prompt.artifactIds, keepArt, setKeepArt)}
          {renderBucket('Creature', prompt.creatureIds, keepCre, setKeepCre)}
          {renderBucket('Enchantment', prompt.enchantmentIds, keepEnch, setKeepEnch)}
          {renderBucket('Planeswalker', prompt.planeswalkerIds, keepPw, setKeepPw)}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="danger"
            onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: chosen.join(',') })}
          >
            Confirm &amp; Sacrifice {sacCount} Rest
          </button>
        </div>
      </div>
    </div>
  );
};

export const ChoicePromptModal: React.FC<{
  state: GameState;
  prompt: Extract<EnginePrompt, { kind: 'MAY_TRIGGER' | 'COMMANDER_ZONE_CHOICE' | 'SHOCKLAND_CHOICE' | 'READ_AHEAD_CHOICE' | 'CHOOSE_MANA_COLOR' | 'WARD_PAYMENT' | 'PAY_OR_SACRIFICE' | 'PAY_ENERGY_CHOICE' | 'BOUNCE_OWN_CHOICE' | 'CHOOSE_TARGET_DAMAGE' | 'KEEP_PER_TYPE_CHOICE' }>;
  onDispatch: (a: GameAction) => void;
  onClose: () => void;
}> = ({ state, prompt, onDispatch, onClose }) => {
  const player = state.players[prompt.seatIdx];

  if (prompt.kind === 'CHOOSE_MANA_COLOR') {
    const manaMeta: Record<string, { label: string; bg: string; fg: string; border: string }> = {
      W: { label: '☀️ White {W}', bg: '#f8fafc', fg: '#0f172a', border: '#cbd5e1' },
      U: { label: '💧 Blue {U}', bg: '#1d4ed8', fg: '#eff6ff', border: '#60a5fa' },
      B: { label: '💀 Black {B}', bg: '#1e1b2e', fg: '#e9d5ff', border: '#a855f7' },
      R: { label: '🔥 Red {R}', bg: '#b91c1c', fg: '#fef2f2', border: '#f87171' },
      G: { label: '🌲 Green {G}', bg: '#15803d', fg: '#f0fdf4', border: '#4ade80' },
      C: { label: '◇ Colorless {C}', bg: '#475569', fg: '#f8fafc', border: '#94a3b8' }
    };
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 500 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>💎 Choose Mana Color &mdash; {prompt.cardName}</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13, color: '#e2e8f0', lineHeight: 1.5 }}>
              Choose {prompt.amount > 1 ? `which color for ${prompt.amount} mana` : 'a color of mana'} to add from{' '}
              <strong>{prompt.cardName}</strong>
              {prompt.sacSelf ? ' (will sacrifice)' : ''}.
              {!prompt.allowedColors.includes('C') && (
                <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4 }}>
                  CR 106.1a/b: Colorless is not a color — choose one of the legal colors below.
                </div>
              )}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {prompt.allowedColors.map(col => {
                const m = manaMeta[col] || { label: `{${col}}`, bg: '#334155', fg: '#fff', border: '#64748b' };
                return (
                  <button
                    key={col}
                    type="button"
                    style={{
                      flex: '1 1 130px',
                      padding: '10px 12px',
                      fontWeight: 700,
                      background: m.bg,
                      color: m.fg,
                      border: `1px solid ${m.border}`
                    }}
                    onClick={() =>
                      onDispatch({
                        type: 'RESOLVE_PROMPT',
                        seatIdx: prompt.seatIdx,
                        promptId: prompt.id,
                        choice: col
                      })
                    }
                  >
                    {m.label}{prompt.amount > 1 ? ` ×${prompt.amount}` : ''}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="modal-foot">
            <button
              type="button"
              onClick={() =>
                onDispatch({
                  type: 'RESOLVE_PROMPT',
                  seatIdx: prompt.seatIdx,
                  promptId: prompt.id,
                  choice: 'CANCEL'
                })
              }
            >
              ✕ Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'READ_AHEAD_CHOICE') {
    const romans = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
    const chapters = Array.from({ length: prompt.maxChapter }, (_, idx) => idx + 1);
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>📖 Read Ahead &mdash; {prompt.cardName}</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12.5, color: '#e2e8f0', lineHeight: 1.5 }}>
              Choose a chapter (1&ndash;{prompt.maxChapter}) for {prompt.cardName} to enter with that many lore counters. Skipped chapters will not trigger this turn (CR 702.155).
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {chapters.map(ch => {
                const summary = prompt.chapterSummaries.find(s => s.chapter === ch)?.text || `Start at Chapter ${romans[ch] || ch}`;
                return (
                  <button
                    key={ch}
                    type="button"
                    className={ch === 1 ? 'primary' : ''}
                    style={{ textAlign: 'left', padding: '8px 12px' }}
                    onClick={() =>
                      onDispatch({
                        type: 'RESOLVE_PROMPT',
                        seatIdx: prompt.seatIdx,
                        promptId: prompt.id,
                        choice: String(ch)
                      })
                    }
                  >
                    <strong>Chapter {romans[ch] || ch} ({ch} Lore)</strong> &mdash; {summary}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'MAY_TRIGGER') {
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>❓ Optional Trigger &mdash; {prompt.sourceName}</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12.5, color: '#e2e8f0', lineHeight: 1.5 }}>{prompt.text}</div>
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              Choose whether {player?.name || `Seat ${prompt.seatIdx + 1}`} uses this optional ability.
            </div>
          </div>
          <div className="modal-foot">
            <button
              type="button"
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'NO' })}
            >
              ✕ Decline
            </button>
            <button
              type="button"
              className="success"
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'YES' })}
            >
              ✅ Yes, Use Ability
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'COMMANDER_ZONE_CHOICE') {
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>👑 Commander Zone Choice (CR 903.9a)</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, color: '#fde68a', fontWeight: 700 }}>
              {prompt.cardName} was put into your {prompt.fromZone}.
            </div>
            <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.5 }}>
              As a State-Based Action, you may return your Commander to the Command Zone (next cast adds +2 Commander Tax), or leave it in your {prompt.fromZone}.
            </div>
          </div>
          <div className="modal-foot">
            <button
              type="button"
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'STAY' })}
            >
              Keep in {prompt.fromZone}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'COMMAND' })}
            >
              👑 Return to Command Zone
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'PAY_OR_SACRIFICE') {
    const needE = prompt.cost.energyCost || 0;
    const haveE = player?.counters.energy || 0;
    const needLife = prompt.cost.lifeCost || 0;
    const haveLife = player?.life || 0;
    const canAffordE = haveE >= needE;
    const canAffordLife = haveLife >= needLife;
    const canPay = canAffordE && canAffordLife;
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>⚠️ Ongoing Cost &mdash; {prompt.sourceName}</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, color: '#fde68a', fontWeight: 700 }}>
              Pay {prompt.cost.label} to keep {prompt.sourceName} on the battlefield?
            </div>
            <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.5 }}>
              If {player?.name || `Seat ${prompt.seatIdx + 1}`} does not pay {prompt.cost.label}, {prompt.sourceName} will be sacrificed (and any permanent exiled until it leaves will return).
            </div>
            {needE > 0 && (
              <div style={{ fontSize: 11.5, color: canAffordE ? '#38bdf8' : '#f87171', fontWeight: 700 }}>
                ⚡ Energy Available: {haveE} / {needE} required
              </div>
            )}
            {needLife > 0 && (
              <div style={{ fontSize: 11.5, color: canAffordLife ? '#a7f3d0' : '#f87171', fontWeight: 700 }}>
                ❤️ Life Available: {haveLife} / {needLife} required
              </div>
            )}
          </div>
          <div className="modal-foot">
            <button
              type="button"
              className="danger"
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'SACRIFICE' })}
            >
              ☠️ Sacrifice {prompt.sourceName}
            </button>
            <button
              type="button"
              className="success"
              disabled={!canPay}
              title={canPay ? `Pay ${prompt.cost.label}` : 'Insufficient resources to pay'}
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'PAY' })}
            >
              💳 Pay {prompt.cost.label} (Keep)
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'PAY_ENERGY_CHOICE') {
    const amounts = Array.from({ length: prompt.maxEnergy + 1 }, (_, i) => i);
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>⚡ Pay Energy &mdash; {prompt.sourceName}</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, color: '#e2e8f0', lineHeight: 1.5 }}>
              Choose how much {'{E}'} to pay for <strong>{prompt.sourceName}</strong> to deal that much damage to <strong>{prompt.targetName}</strong> (Available: {prompt.maxEnergy} {'{E}'}).
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {amounts.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  className={amt > 0 ? 'primary' : ''}
                  onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: String(amt) })}
                >
                  Pay {amt} {'{E}'} ({amt} dmg)
                </button>
              ))}
            </div>
          </div>
          <div className="modal-foot">
            <button
              type="button"
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: '0' })}
            >
              Pay 0 {'{E}'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'BOUNCE_OWN_CHOICE') {
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>↩️ Return {prompt.filterLabel} to Hand &mdash; {prompt.sourceName}</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, color: '#e2e8f0', lineHeight: 1.5 }}>
              Choose a {prompt.filterLabel} you control to return to its owner&apos;s hand:
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {prompt.cardIds.map((cid) => {
                const c = state.cards[cid];
                if (!c) return null;
                return (
                  <button
                    key={cid}
                    type="button"
                    className="primary"
                    onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: cid })}
                  >
                    {c.name}{c.tapped ? ' (Tapped)' : ''}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'CHOOSE_TARGET_DAMAGE') {
    const legal = getLegalTargetsForRequirement(state, prompt.seatIdx, prompt.targetRequirement);
    const playerTargets = legal.filter(t => t.kind === 'player');
    const cardTargets = legal.filter(t => t.kind === 'card' && t.id);
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>🎯 Deal {prompt.amount} Damage &mdash; {prompt.sourceName}</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, color: '#e2e8f0', lineHeight: 1.5 }}>
              {prompt.reason}
            </div>
            {playerTargets.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#fca5a5' }}>Players:</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {playerTargets.map(t => {
                    const tp = t.seatIdx !== undefined ? state.players[t.seatIdx] : undefined;
                    return (
                      <button
                        key={`p_${t.seatIdx}`}
                        type="button"
                        className={t.seatIdx !== prompt.seatIdx ? 'danger' : ''}
                        onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: `player:${t.seatIdx}` })}
                      >
                        🔥 {tp?.name || t.label} (Life: {tp?.life ?? '?'})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {cardTargets.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#fde68a' }}>Creatures &amp; Planeswalkers:</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {cardTargets.map(t => {
                    const tc = t.id ? state.cards[t.id] : undefined;
                    const td = t.id ? state.derived.byCardId[t.id] : undefined;
                    if (!tc) return null;
                    const ownerLabel = state.players[tc.controllerSeat]?.name || `S${tc.controllerSeat + 1}`;
                    const stat = td?.hasPT
                      ? `${td.power}/${td.toughness}${td.damage ? `(-${td.damage})` : ''}`
                      : td?.isPlaneswalker
                      ? `♦${td.loyalty}`
                      : '';
                    return (
                      <button
                        key={tc.id}
                        type="button"
                        className={tc.controllerSeat !== prompt.seatIdx ? 'primary' : ''}
                        onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: `card:${tc.id}` })}
                      >
                        🎯 {td?.name || tc.name} {stat ? `[${stat}]` : ''} ({ownerLabel})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'KEEP_PER_TYPE_CHOICE') {
    return <KeepPerTypeModal state={state} prompt={prompt} onDispatch={onDispatch} onClose={onClose} />;
  }

  if (prompt.kind === 'WARD_PAYMENT') {
    return (
      <div className="modal-backdrop">
        <div className="modal-card" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
          <div className="modal-head">
            <h3>🛡️ Ward Trigger (CR 702.21) &mdash; {prompt.sourceName}</h3>
            <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 13, color: '#93c5fd', fontWeight: 700 }}>
              Pay Ward ({prompt.wardCost.label}) to keep {prompt.targetStackName} on The Stack?
            </div>
            <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.5 }}>
              If {player?.name || `Seat ${prompt.seatIdx + 1}`} declines or cannot pay {prompt.wardCost.label}, {prompt.targetStackName} will be countered!
            </div>
          </div>
          <div className="modal-foot">
            <button
              type="button"
              className="danger"
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'DECLINE' })}
            >
              🚫 Decline (Counter Spell)
            </button>
            <button
              type="button"
              className="success"
              onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'PAY' })}
            >
              ✅ Pay Ward ({prompt.wardCost.label})
            </button>
          </div>
        </div>
      </div>
    );
  }

  const canPayLife = (player?.life ?? 0) >= prompt.lifeCost;
  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>⚡ Shockland &mdash; {prompt.cardName}</h3>
          <button type="button" onClick={onClose} title="Minimize to Right Rail">&times;</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13, color: '#e2e8f0', lineHeight: 1.5 }}>
            As <strong>{prompt.cardName}</strong> enters the battlefield, you may pay <strong>{prompt.lifeCost} life</strong> (Life: {player?.life ?? 0} &rarr; {(player?.life ?? 0) - prompt.lifeCost}). If you don&apos;t, it enters tapped.
          </div>
        </div>
        <div className="modal-foot">
          <button
            type="button"
            onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'TAPPED' })}
          >
            ↪️ Enter Tapped
          </button>
          <button
            type="button"
            className="warn"
            disabled={!canPayLife}
            onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: prompt.seatIdx, promptId: prompt.id, choice: 'PAY_2' })}
          >
            💔 Pay {prompt.lifeCost} Life (Untapped)
          </button>
        </div>
      </div>
    </div>
  );
};

export const MatchControlModal: React.FC<{
  state: GameState;
  activeControlSeat: number;
  isLocal: boolean;
  onDispatch: (a: GameAction) => void;
  onOpenDeckbuilder: () => void;
  onRematch: () => void;
  onLeaveToLobby: () => void;
  onClose: () => void;
}> = ({
  state,
  activeControlSeat,
  isLocal,
  onDispatch,
  onOpenDeckbuilder,
  onRematch,
  onLeaveToLobby,
  onClose
}) => {
  const m = state.match;
  const rules = FORMAT_RULES[state.format];
  const lastResult = m.results[m.results.length - 1];
  const chooserSeat = m.playDrawChooserSeat;
  const chooserPlayer = chooserSeat !== null ? state.players[chooserSeat] : null;
  const canChoosePlayDraw =
    m.status === 'BETWEEN_GAMES' &&
    chooserSeat !== null &&
    (chooserSeat === activeControlSeat || (isLocal && !chooserPlayer?.isAI));

  const title =
    m.status === 'COMPLETE'
      ? m.matchIsDraw
        ? '🤝 Match Ended in a Draw'
        : `🏆 Match Winner: ${state.players[m.matchWinnerSeat ?? 0]?.name || 'Winner'}`
      : m.status === 'BETWEEN_GAMES'
        ? lastResult?.isDraw
          ? `🤝 Game ${lastResult.gameNumber} Drawn — Next Game`
          : `🏆 ${state.players[lastResult?.winnerSeat ?? 0]?.name || 'Player'} Won Game ${lastResult?.gameNumber ?? m.gameNumber}`
        : `🏆 Match Controls — Game ${m.gameNumber}`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 560 }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" onClick={onClose} title="Close">&times;</button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Live Match Scoreboard */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', background: '#0b1220', borderRadius: 10, border: '1px solid var(--border)' }}>
            <div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                {rules.label} &bull; {m.bestOf > 1 ? `Best of ${m.bestOf} (First to ${m.winsNeeded})` : 'Single Game'}
              </div>
              <div style={{ fontSize: 16, fontWeight: 800, color: '#f8fafc', marginTop: 2 }}>
                {state.players.map((p, idx) => (
                  <span key={p.seatIdx}>
                    {idx > 0 ? '  —  ' : ''}
                    {p.name}: <span style={{ color: '#38bdf8' }}>{m.wins[p.seatIdx] || 0}</span>
                  </span>
                ))}
                {m.draws > 0 && <span style={{ color: '#fbbf24', marginLeft: 10 }}>({m.draws} Draw{m.draws === 1 ? '' : 's'})</span>}
              </div>
            </div>
            <span className={`badge ${m.status === 'COMPLETE' ? 'warn' : m.status === 'BETWEEN_GAMES' ? 'accent' : 'live'}`}>
              {m.status === 'COMPLETE' ? 'COMPLETE' : m.status === 'BETWEEN_GAMES' ? `NEXT: GAME ${m.gameNumber + 1}` : `GAME ${m.gameNumber}`}
            </span>
          </div>

          {/* Game-by-Game History */}
          {m.results.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase' }}>Game History</div>
              {m.results.map(r => (
                <div key={r.gameNumber} style={{ fontSize: 12, padding: '5px 8px', background: 'rgba(15, 23, 42, 0.7)', borderRadius: 6, display: 'flex', justifyContent: 'space-between' }}>
                  <span>
                    <strong>Game {r.gameNumber}:</strong>{' '}
                    {r.isDraw
                      ? 'Draw'
                      : `${state.players[r.winnerSeat ?? 0]?.name || `Seat ${(r.winnerSeat ?? 0) + 1}`} won`}
                  </span>
                  <span style={{ color: 'var(--muted)' }}>Turn {r.turns} &bull; {r.reason}</span>
                </div>
              ))}
            </div>
          )}

          {/* Between-Games Play/Draw Selection (MTR 2.2) */}
          {m.status === 'BETWEEN_GAMES' && (
            <div style={{ padding: 12, background: 'rgba(30, 58, 138, 0.25)', border: '1px solid rgba(56, 189, 248, 0.45)', borderRadius: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 12.5, color: '#e0f2fe', fontWeight: 700 }}>
                {chooserPlayer
                  ? `${chooserPlayer.name} chooses Play or Draw for Game ${m.gameNumber + 1} (MTR 2.2)`
                  : `Ready to start Game ${m.gameNumber + 1}`}
              </div>
              {canChoosePlayDraw && chooserSeat !== null ? (
                <div className="lobby-row">
                  <button
                    type="button"
                    className="primary"
                    style={{ flex: 1 }}
                    onClick={() => {
                      onDispatch({ type: 'CHOOSE_PLAY_DRAW', seatIdx: chooserSeat, play: true });
                      onClose();
                    }}
                  >
                    ⚡ Play First (On the Play)
                  </button>
                  <button
                    type="button"
                    className="success"
                    style={{ flex: 1 }}
                    onClick={() => {
                      onDispatch({ type: 'CHOOSE_PLAY_DRAW', seatIdx: chooserSeat, play: false });
                      onClose();
                    }}
                  >
                    🃏 Draw First (On the Draw)
                  </button>
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  Waiting for {chooserPlayer?.name || 'opponent'} to choose Play or Draw...
                </div>
              )}
              {rules.hasSideboard && (
                <button type="button" onClick={onOpenDeckbuilder}>
                  📚 Sideboard / Update Deck for Game {m.gameNumber + 1}
                </button>
              )}
            </div>
          )}

          {/* In-Game or Between-Games Concede / Draw Controls */}
          {m.status !== 'COMPLETE' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase' }}>
                Match Actions ({state.players[activeControlSeat]?.name})
              </div>
              <div className="lobby-row" style={{ flexWrap: 'wrap' }}>
                {m.status === 'IN_GAME' && m.bestOf > 1 && (
                  <button
                    type="button"
                    className="warn"
                    onClick={() => {
                      onDispatch({ type: 'CONCEDE', seatIdx: activeControlSeat, scope: 'game' });
                    }}
                  >
                    🏳️ Concede Game {m.gameNumber}
                  </button>
                )}
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    onDispatch({ type: 'CONCEDE', seatIdx: activeControlSeat, scope: 'match' });
                  }}
                >
                  🏳️ Concede Match
                </button>
                {m.status === 'IN_GAME' && (
                  <button
                    type="button"
                    onClick={() => {
                      onDispatch({ type: 'OFFER_DRAW', seatIdx: activeControlSeat, scope: 'game' });
                      onClose();
                    }}
                  >
                    🤝 Offer Game Draw
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onDispatch({ type: 'OFFER_DRAW', seatIdx: activeControlSeat, scope: 'match' });
                    onClose();
                  }}
                >
                  🤝 Offer Match Draw
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="modal-foot">
          {m.status === 'COMPLETE' ? (
            <>
              <button type="button" onClick={onLeaveToLobby}>🚪 Back to Lobby</button>
              {isLocal && (
                <button type="button" className="primary" onClick={onRematch}>
                  🔄 Rematch ({rules.label}{m.bestOf > 1 ? ` Bo${m.bestOf}` : ''})
                </button>
              )}
            </>
          ) : (
            <button type="button" onClick={onClose}>Close</button>
          )}
        </div>
      </div>
    </div>
  );
};
