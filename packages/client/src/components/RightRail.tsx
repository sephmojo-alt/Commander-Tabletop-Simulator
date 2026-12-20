import React, { useState } from 'react';
import {
  compileCardDSL,
  getActivatableAbilities,
  type ActivatableAbilityStatus,
  type CardObject,
  type GameAction,
  type GameState,
  type QueuedTrigger,
  type QuickEffectSpec,
  type StackItem,
  type TargetRef
} from '@mind-sculptor/engine';
import type { DraggedCardInfo } from './Battlefield.js';
import { getDisplayCardImg } from '../services/scryfall.js';

interface RightRailProps {
  state: GameState;
  activeControlSeat: number;
  inspectedCard: CardObject | null;
  hoveredStackId: string | null;
  validTargetStackIds: Set<string>;
  draggingCard?: DraggedCardInfo | null;
  dropHoverKey?: string | null;
  onDropHover?: (key: string | null) => void;
  onDropOnStack?: (dragged: DraggedCardInfo) => void;
  onDropOnStackItem?: (dragged: DraggedCardInfo, item: StackItem) => void;
  hoverZoomEnabled?: boolean;
  onToggleHoverZoom?: () => void;
  onMagnifyInspectorCard?: (card: CardObject | null) => void;
  onSelectTarget?: (target: TargetRef) => void;
  onActivateAbility?: (card: CardObject, status: ActivatableAbilityStatus) => void;
  onStackTrigger?: (tr: QueuedTrigger) => void;
  onOpenPrompt?: (promptId: string) => void;
  onStackContext?: (e: React.MouseEvent, item: StackItem) => void;
  onHoverStack: (id: string | null) => void;
  onDispatch: (action: GameAction) => void;
  onReportBug: (card?: CardObject) => void;
}

export const RightRail: React.FC<RightRailProps> = ({
  state,
  activeControlSeat,
  inspectedCard,
  hoveredStackId,
  validTargetStackIds,
  draggingCard,
  dropHoverKey,
  onDropHover,
  onDropOnStack,
  onDropOnStackItem,
  hoverZoomEnabled = true,
  onToggleHoverZoom,
  onMagnifyInspectorCard,
  onSelectTarget,
  onActivateAbility,
  onStackTrigger,
  onOpenPrompt,
  onStackContext,
  onHoverStack,
  onDispatch,
  onReportBug
}) => {
  const [chatText, setChatText] = useState('');
  const [largeInspector, setLargeInspector] = useState(false);

  // Resolve live card object from state if still present so derived layers refresh live!
  const liveCard = inspectedCard ? (state.cards[inspectedCard.id] || inspectedCard) : null;
  const liveDerived = liveCard ? state.derived.byCardId[liveCard.id] : undefined;
  const liveAbilities =
    liveCard && liveCard.zone === 'battlefield' && liveCard.controllerSeat === activeControlSeat
      ? getActivatableAbilities(state, activeControlSeat, liveCard.id)
      : [];
  const yieldedKeys = state.priority.yieldedTriggerKeys[activeControlSeat] || [];

  const runQuickEffect = (seatIdx: number, qe: QuickEffectSpec) => {
    const amt = qe.count ?? qe.amount ?? 1;
    switch (qe.type) {
      case 'draw':
        onDispatch({ type: 'DRAW_CARD', seatIdx, count: amt });
        break;
      case 'token':
        onDispatch({ type: 'CREATE_TOKEN', seatIdx, name: qe.tokenName || 'Token', typeLine: 'Token', count: amt });
        break;
      case 'gainLife':
        onDispatch({ type: 'ADJUST_LIFE', seatIdx, targetSeat: seatIdx, delta: amt });
        break;
      case 'selfLoseLife':
        onDispatch({ type: 'ADJUST_LIFE', seatIdx, targetSeat: seatIdx, delta: -amt });
        break;
      case 'opponentsLoseLife':
        state.players.forEach(p => {
          if (p.seatIdx !== seatIdx) onDispatch({ type: 'ADJUST_LIFE', seatIdx, targetSeat: p.seatIdx, delta: -amt });
        });
        break;
      case 'energy':
        onDispatch({ type: 'ADD_PLAYER_COUNTERS', seatIdx, targetSeat: seatIdx, counterType: 'energy', amount: amt });
        break;
    }
  };

  return (
    <aside className="right-rail" aria-label="Mind Sculptor Inspector, Prompts, Stack and Log">
      {/* 1. Pinned Card Inspector */}
      <section className="rail-card">
        <div className="rail-header">
          <span>Card Inspector</span>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            {onToggleHoverZoom && (
              <button
                type="button"
                className={hoverZoomEnabled ? 'active-pill' : ''}
                onClick={onToggleHoverZoom}
                title="Toggle floating magnified hover preview"
              >
                🔍 {hoverZoomEnabled ? 'Hover On' : 'Hover Off'}
              </button>
            )}
            {liveCard && (
              <button
                type="button"
                className={largeInspector ? 'active-pill' : ''}
                onClick={() => setLargeInspector(v => !v)}
                title="Toggle large card preview inside Card Inspector"
              >
                {largeInspector ? '⊟ Compact' : '⊞ Magnify'}
              </button>
            )}
            {liveCard ? (
              <button type="button" onClick={() => onReportBug(liveCard)} title="Report broken interaction for this card">
                🐛
              </button>
            ) : (
              <span style={{ fontWeight: 500, color: 'var(--muted)', fontSize: 10 }}>Hover any card</span>
            )}
          </div>
        </div>
        {!liveCard ? (
          <div style={{ padding: '12px 10px', fontSize: 11, color: 'var(--muted)', textAlign: 'center' }}>
            Hover any card on the board, hand, or stack to inspect full art, Oracle text, keywords, and CR 613 layers.
          </div>
        ) : (
          <div className={`inspector-body ${largeInspector ? 'is-large' : ''}`}>
            {(() => {
              const dispImg = getDisplayCardImg(liveCard);
              return dispImg ? (
                <img
                  className="inspector-art"
                  src={dispImg}
                  alt={liveCard.name}
                  title="Hover to magnify • Click to toggle large preview"
                  onMouseEnter={() => onMagnifyInspectorCard?.(liveCard)}
                  onMouseLeave={() => onMagnifyInspectorCard?.(null)}
                  onClick={() => setLargeInspector(v => !v)}
                />
              ) : (
                <div
                  className="inspector-art"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, padding: 6, textAlign: 'center' }}
                  onMouseEnter={() => onMagnifyInspectorCard?.(liveCard)}
                  onMouseLeave={() => onMagnifyInspectorCard?.(null)}
                  onClick={() => setLargeInspector(v => !v)}
                >
                  {liveDerived?.name || liveCard.name}
                </div>
              );
            })()}
            <div className="inspector-meta">
              {(() => {
                const activeFace = liveCard.faces?.[liveCard.activeFaceIndex || 0];
                const dispMana = activeFace ? activeFace.manaCost : liveCard.manaCost;
                const dispOracle = activeFace ? activeFace.oracleText : liveCard.oracleText;
                return (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, fontWeight: 800, color: '#f8fafc' }}>
                      <span>{liveDerived?.name || activeFace?.name || liveCard.name}</span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        {(() => {
                          const cov = compileCardDSL(liveCard);
                          if (cov.compileCoverage === 'FULL') {
                            return <span className="badge live" style={{ fontSize: 9 }} title="All card abilities compiled into automated rules">✓ Auto</span>;
                          }
                          if (cov.compileCoverage === 'PARTIAL') {
                            return (
                              <span
                                className="badge warn"
                                style={{ fontSize: 9 }}
                                title={`Partially automated — unparsed: ${(cov.unparsedClauses || []).join(' | ')}`}
                              >
                                ⚠ Partial
                              </span>
                            );
                          }
                          return (
                            <span
                              className="badge"
                              style={{ fontSize: 9 }}
                              title={`Manual resolution — unparsed: ${(cov.unparsedClauses || []).join(' | ')}`}
                            >
                              Manual
                            </span>
                          );
                        })()}
                        <span>{dispMana}</span>
                      </span>
                    </div>
                    <div style={{ fontSize: 9.5, color: 'var(--muted)', marginBottom: 3 }}>
                      {liveDerived?.typeLine || activeFace?.typeLine || liveCard.typeLine}
                      {liveDerived?.hasPT ? ` • ${liveDerived.power}/${liveDerived.toughness}` : ''}
                      {liveDerived?.isPlaneswalker ? ` • Loyalty ${liveDerived.loyalty}` : ''}
                    </div>
                    {(liveDerived?.keywords || liveCard.keywords).length > 0 && (
                      <div style={{ color: '#7dd3fc', fontWeight: 700, marginBottom: 3 }}>
                        {(liveDerived?.keywords || liveCard.keywords).join(' • ')}
                      </div>
                    )}
                    {dispOracle && (
                      <div style={{ whiteSpace: 'pre-line', color: '#cbd5e1', fontSize: 10 }}>{dispOracle}</div>
                    )}
                  </>
                );
              })()}
              {liveDerived && liveDerived.appliedEffects.length > 0 && (
                <div className="inspector-layers">
                  <strong>CR 613 Layers:</strong> {liveDerived.appliedEffects.join(' • ')}
                </div>
              )}
            </div>
          </div>
        )}
        {liveAbilities.length > 0 && liveCard && onActivateAbility && (
          <div className="inspector-abilities">
            {liveAbilities.map(st => {
              const ab = st.ability;
              const icon =
                ab.kind === 'EQUIP' ? '⚔️' :
                ab.kind === 'LOYALTY' ? '💎' :
                ab.kind === 'FETCH_LAND' ? '🗺️' :
                ab.kind === 'SAC_MANA' ? '💰' :
                ab.kind === 'SAC_DRAW' ? '🔍' :
                ab.kind === 'SAC_GAIN_LIFE' ? '🍎' : '⚡';
              return (
                <button
                  key={ab.actIdx}
                  type="button"
                  className={st.canActivate ? 'primary' : ''}
                  disabled={!st.canActivate}
                  title={st.reason || ab.effectText}
                  onClick={() => onActivateAbility(liveCard, st)}
                >
                  {icon} {ab.label || ab.costText}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. Engine Prompts (CR 616.1 Replacement Choice, CR 704.5j Legend Rule, Rollback Vote) */}
      {state.prompts.length > 0 && (
        <section className="rail-card is-prompt">
          <div className="rail-header" style={{ background: 'rgba(120, 53, 15, 0.8)', color: '#fef3c7' }}>
            <span>⚠️ Action Required ({state.prompts.length})</span>
          </div>
          <div className="rail-list">
            {state.prompts.map(pr => (
              <div key={pr.id} className="trig-row">
                {pr.kind === 'REPLACEMENT_CHOICE' && (
                  <>
                    <strong>CR 616.1 Replacement Order (Seat {pr.seatIdx + 1})</strong>
                    <div className="stack-oracle">{pr.description}</div>
                    <div className="row-actions">
                      {pr.candidateEffectIds.map(eid => {
                        const eff = state.derived.activeReplacements.find(r => r.id === eid);
                        return (
                          <button
                            key={eid}
                            type="button"
                            className="primary"
                            onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: eid })}
                          >
                            Apply {eff?.sourceName || eid} First
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
                {pr.kind === 'LEGEND_RULE' && (
                  <>
                    <strong>Legend Rule: Keep 1 {pr.legendName}</strong>
                    <div className="row-actions">
                      {pr.cardIds.map((cid, idx) => (
                        <button
                          key={cid}
                          type="button"
                          className="primary"
                          onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: cid })}
                        >
                          Keep Copy #{idx + 1}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {pr.kind === 'ROLLBACK_VOTE' && (
                  <>
                    <strong>Rollback Request → Seq #{pr.targetSeq}</strong>
                    <div className="stack-oracle">{pr.reason} ({pr.approvals.length}/{pr.requiredSeats.length} approved)</div>
                    <div className="row-actions">
                      <button type="button" className="success" onClick={() => onDispatch({ type: 'VOTE_ROLLBACK', seatIdx: activeControlSeat, promptId: pr.id, approve: true })}>
                        Approve
                      </button>
                      <button type="button" className="danger" onClick={() => onDispatch({ type: 'VOTE_ROLLBACK', seatIdx: activeControlSeat, promptId: pr.id, approve: false })}>
                        Decline
                      </button>
                    </div>
                  </>
                )}
                {pr.kind === 'SCRY_SURVEIL' && (
                  <>
                    <strong>🔮 {pr.mode === 'surveil' ? 'Surveil' : 'Scry'} {pr.cardIds.length} ({pr.sourceName})</strong>
                    <div className="stack-oracle">Seat {pr.seatIdx + 1} choosing Top / Bottom{pr.mode === 'surveil' ? ' / Graveyard' : ''}.</div>
                    {pr.seatIdx === activeControlSeat && onOpenPrompt && (
                      <div className="row-actions">
                        <button type="button" className="primary" onClick={() => onOpenPrompt(pr.id)}>
                          Open {pr.mode === 'surveil' ? 'Surveil' : 'Scry'}
                        </button>
                      </div>
                    )}
                  </>
                )}
                {pr.kind === 'TUTOR_LIBRARY' && (
                  <>
                    <strong>🗺️ Search Library ({pr.sourceName})</strong>
                    <div className="stack-oracle">Seat {pr.seatIdx + 1} tutoring to {pr.destination} ({pr.cardIds.length} matches).</div>
                    {pr.seatIdx === activeControlSeat && onOpenPrompt && (
                      <div className="row-actions">
                        <button type="button" className="primary" onClick={() => onOpenPrompt(pr.id)}>
                          Open Library Search
                        </button>
                      </div>
                    )}
                  </>
                )}
                {pr.kind === 'MULLIGAN_DECISION' && (
                  <>
                    <strong>🎴 Opening Hand Decision (Seat {pr.seatIdx + 1})</strong>
                    <div className="stack-oracle">
                      Mulligan #{pr.mulligansTaken} &bull; {pr.cardsToBottom > 0 ? `Keep puts ${pr.cardsToBottom} on bottom` : '0 cards to bottom'}
                    </div>
                    {pr.seatIdx === activeControlSeat && onOpenPrompt && (
                      <div className="row-actions">
                        <button type="button" className="primary" onClick={() => onOpenPrompt(pr.id)}>
                          Open Mulligan Decision
                        </button>
                      </div>
                    )}
                  </>
                )}
                {pr.kind === 'HAND_CHOICE' && (
                  <>
                    <strong>✋ Hand Choice Required ({pr.sourceName})</strong>
                    <div className="stack-oracle">
                      Seat {pr.seatIdx + 1} must choose {pr.count} card(s) ({pr.actionKind.replace('_', ' ')}).
                    </div>
                    {pr.seatIdx === activeControlSeat && onOpenPrompt && (
                      <div className="row-actions">
                        <button type="button" className="primary" onClick={() => onOpenPrompt(pr.id)}>
                          Open Card Picker
                        </button>
                      </div>
                    )}
                  </>
                )}
                {pr.kind === 'MAY_TRIGGER' && (
                  <>
                    <strong>❓ Optional Trigger ({pr.sourceName})</strong>
                    <div className="stack-oracle">{pr.text}</div>
                    {pr.seatIdx === activeControlSeat && (
                      <div className="row-actions">
                        <button type="button" className="success" onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: 'YES' })}>
                          ✅ Yes
                        </button>
                        <button type="button" onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: 'NO' })}>
                          ✕ Decline
                        </button>
                      </div>
                    )}
                  </>
                )}
                {pr.kind === 'COMMANDER_ZONE_CHOICE' && (
                  <>
                    <strong>👑 Commander Zone (CR 903.9a)</strong>
                    <div className="stack-oracle">{pr.cardName} went to {pr.fromZone}. Return it to Command Zone?</div>
                    {pr.seatIdx === activeControlSeat && (
                      <div className="row-actions">
                        <button type="button" className="primary" onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: 'COMMAND' })}>
                          👑 Command Zone
                        </button>
                        <button type="button" onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: 'STAY' })}>
                          Keep in {pr.fromZone}
                        </button>
                      </div>
                    )}
                  </>
                )}
                {pr.kind === 'SHOCKLAND_CHOICE' && (
                  <>
                    <strong>⚡ Shockland ({pr.cardName})</strong>
                    <div className="stack-oracle">Pay {pr.lifeCost} life for {pr.cardName} to enter untapped?</div>
                    {pr.seatIdx === activeControlSeat && (
                      <div className="row-actions">
                        <button
                          type="button"
                          className="warn"
                          disabled={(state.players[pr.seatIdx]?.life ?? 0) < pr.lifeCost}
                          onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: 'PAY_2' })}
                        >
                          💔 Pay {pr.lifeCost} Life
                        </button>
                        <button type="button" onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: 'TAPPED' })}>
                          ↪️ Enter Tapped
                        </button>
                      </div>
                    )}
                  </>
                )}
                {pr.kind === 'CHOOSE_MANA_COLOR' && (
                  <>
                    <strong>💎 Choose Mana Color ({pr.cardName})</strong>
                    <div className="stack-oracle">
                      Add {pr.amount} mana{pr.sacSelf ? ' (sacrifices permanent)' : ''}:
                    </div>
                    {pr.seatIdx === activeControlSeat && (
                      <div className="row-actions" style={{ flexWrap: 'wrap', gap: 4 }}>
                        {pr.allowedColors.map(col => (
                          <button
                            key={col}
                            type="button"
                            className="primary"
                            onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: col })}
                          >
                            {`{${col}}`}{pr.amount > 1 ? `×${pr.amount}` : ''}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => onDispatch({ type: 'RESOLVE_PROMPT', seatIdx: pr.seatIdx, promptId: pr.id, choice: 'CANCEL' })}
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </>
                )}
                {(pr.kind === 'CHOOSE_TARGET_DAMAGE' || pr.kind === 'KEEP_PER_TYPE_CHOICE' || pr.kind === 'PAY_ENERGY_CHOICE' || pr.kind === 'BOUNCE_OWN_CHOICE' || pr.kind === 'READ_AHEAD_CHOICE') && (
                  <>
                    <strong>
                      {pr.kind === 'CHOOSE_TARGET_DAMAGE'
                        ? `🎯 Choose Target (${pr.amount} dmg — ${pr.sourceName})`
                        : pr.kind === 'KEEP_PER_TYPE_CHOICE'
                        ? `⚖️ Keep 1 Per Type (${pr.sourceName})`
                        : pr.kind === 'PAY_ENERGY_CHOICE'
                        ? `⚡ Pay Energy (${pr.sourceName})`
                        : pr.kind === 'READ_AHEAD_CHOICE'
                        ? `📖 Read Ahead (${pr.cardName})`
                        : `↩️ Bounce ${pr.filterLabel} (${pr.sourceName})`}
                    </strong>
                    {pr.seatIdx === activeControlSeat && onOpenPrompt && (
                      <div className="row-actions">
                        <button type="button" className="primary" onClick={() => onOpenPrompt(pr.id)}>
                          Open Choice
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 3. Docked APNAP Trigger Queue */}
      {state.triggerQueue.length > 0 && (
        <section className="rail-card is-triggers">
          <div className="rail-header" style={{ background: 'rgba(69, 26, 3, 0.85)', color: '#fef3c7' }}>
            <span>⚡ Triggers ({state.triggerQueue.length})</span>
            <button type="button" className="primary" onClick={() => onDispatch({ type: 'STACK_ALL_TRIGGERS', seatIdx: activeControlSeat })}>
              Stack All (APNAP)
            </button>
          </div>
          {state.triggerQueue.length > 1 && (
            <div style={{ padding: '4px 8px', fontSize: 10, color: '#fde68a', background: 'rgba(120, 53, 15, 0.35)', borderBottom: '1px solid rgba(245, 158, 11, 0.25)' }}>
              CR 603.3b: Click each trigger in order &mdash; first stacked goes on bottom (resolves LAST).
            </div>
          )}
          <div className="rail-list">
            {state.triggerQueue.map(tr => {
              const isYielded = yieldedKeys.includes(tr.triggerKey);
              return (
                <div key={tr.id} className="trig-row">
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                    <span>{tr.sourceName}</span>
                    <span className="badge">{tr.controllerSeat === state.activeSeat ? 'AP' : 'NAP'} S{tr.controllerSeat + 1}</span>
                  </div>
                  <div className="stack-oracle">{tr.optional ? '[May] ' : ''}{tr.fullText}</div>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        if (tr.targetRequirement && onStackTrigger) {
                          onStackTrigger(tr);
                        } else {
                          onDispatch({ type: 'STACK_TRIGGER', seatIdx: tr.controllerSeat, triggerId: tr.id });
                        }
                      }}
                    >
                      {tr.targetRequirement ? '🎯 Stack & Target' : 'Stack'}
                    </button>
                    <button
                      type="button"
                      className={isYielded ? 'active-pill' : ''}
                      onClick={() => onDispatch({ type: 'TOGGLE_YIELD_TRIGGER', seatIdx: activeControlSeat, triggerKey: tr.triggerKey })}
                      title="Always auto-pass priority when this trigger is on top of the stack"
                    >
                      {isYielded ? '✓ Always Yielding' : 'Always Yield'}
                    </button>
                    {(tr.optional || state.rulesMode !== 'STRICT') && (
                      <button type="button" onClick={() => onDispatch({ type: 'DECLINE_TRIGGER', seatIdx: tr.controllerSeat, triggerId: tr.id })}>
                        {tr.optional ? 'Decline' : 'Dismiss'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 4. Docked Stack (LIFO) */}
      <section
        className={`rail-card is-stack ${draggingCard?.fromZone === 'hand' ? 'is-drop-ready' : ''} ${dropHoverKey === 'stack' ? 'is-drop-over' : ''}`}
        onDragOver={e => {
          if (!draggingCard || draggingCard.fromZone !== 'hand') return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dropHoverKey !== 'stack') onDropHover?.('stack');
        }}
        onDragLeave={e => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          if (dropHoverKey === 'stack') onDropHover?.(null);
        }}
        onDrop={e => {
          e.preventDefault();
          e.stopPropagation();
          onDropHover?.(null);
          let payload = draggingCard || null;
          if (!payload) {
            try {
              const raw = e.dataTransfer.getData('application/x-mind-sculptor-card');
              if (raw) payload = JSON.parse(raw) as DraggedCardInfo;
            } catch {}
          }
          if (payload) onDropOnStack?.(payload);
        }}
      >
        <div className="rail-header">
          <span>The Stack ({state.stack.length})</span>
          {state.rulesMode === 'STRICT' ? (
            <button
              type="button"
              className="success"
              disabled={state.stack.length === 0 || state.priority.holderSeat !== activeControlSeat}
              title={
                state.priority.holderSeat === activeControlSeat
                  ? 'Pass priority to let opponents respond or resolve top of stack (F2)'
                  : `Waiting for ${state.players[state.priority.holderSeat]?.name || `Seat ${state.priority.holderSeat + 1}`} to respond or pass`
              }
              onClick={() => onDispatch({ type: 'PASS_PRIORITY', seatIdx: activeControlSeat })}
            >
              {state.stack.length === 0
                ? 'OK (F2)'
                : state.priority.holderSeat === activeControlSeat
                  ? 'OK / Pass (F2)'
                  : `Waiting S${state.priority.holderSeat + 1}...`}
            </button>
          ) : (
            <button
              type="button"
              className="success"
              disabled={state.stack.length === 0}
              onClick={() => onDispatch({ type: 'RESOLVE_TOP_STACK', seatIdx: activeControlSeat })}
            >
              Resolve (Space)
            </button>
          )}
        </div>
        <div className="rail-list">
          {state.stack.length === 0 ? (
            <div style={{ fontSize: 10.5, color: 'var(--muted)', textAlign: 'center', padding: 4 }}>
              Empty &mdash; click or drag a spell from hand to cast onto The Stack.
            </div>
          ) : (
            [...state.stack].reverse().map((item, idx) => {
              const isYielded = Boolean(item.triggerKey && yieldedKeys.includes(item.triggerKey));
              const isValidStackTarget = validTargetStackIds.has(item.id);
              const sk = `stack_item_${item.id}`;
              return (
                <div
                  key={item.id}
                  data-stack-id={item.id}
                  className={`stack-row ${idx === 0 ? 'is-top' : ''} ${isValidStackTarget ? 'is-valid-target' : ''} ${dropHoverKey === sk ? 'is-drop-over' : ''}`}
                  style={hoveredStackId === item.id ? { borderColor: '#f59e0b' } : undefined}
                  onDragOver={e => {
                    if (!draggingCard || draggingCard.fromZone !== 'hand') return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    if (dropHoverKey !== sk) onDropHover?.(sk);
                  }}
                  onDragLeave={e => {
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    if (dropHoverKey === sk) onDropHover?.(null);
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    onDropHover?.(null);
                    let payload = draggingCard || null;
                    if (!payload) {
                      try {
                        const raw = e.dataTransfer.getData('application/x-mind-sculptor-card');
                        if (raw) payload = JSON.parse(raw) as DraggedCardInfo;
                      } catch {}
                    }
                    if (payload) onDropOnStackItem?.(payload, item);
                  }}
                  onMouseEnter={() => onHoverStack(item.id)}
                  onMouseLeave={() => onHoverStack(null)}
                  onContextMenu={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    onStackContext?.(e, item);
                  }}
                  onClick={() => {
                    if (isValidStackTarget && onSelectTarget) {
                      onSelectTarget({ kind: 'stack', id: item.id, seatIdx: item.controllerSeat, label: item.name });
                    }
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                    <span>{idx === 0 ? '#1 TOP • ' : `#${idx + 1} • `}{item.name}</span>
                    <span className="badge">S{item.controllerSeat + 1}</span>
                  </div>
                  {item.targets.length > 0 && (
                    <div style={{ fontSize: 10, color: '#fde68a' }}>
                      🎯 Target: {item.targets.map(t => t.label).join(', ')}
                    </div>
                  )}
                  {item.oracleText && <div className="stack-oracle">{item.oracleText}</div>}
                  <div className="row-actions">
                    {idx === 0 && (
                      state.rulesMode === 'STRICT' ? (
                        state.priority.holderSeat === activeControlSeat && (
                          <button type="button" className="success" onClick={() => onDispatch({ type: 'PASS_PRIORITY', seatIdx: activeControlSeat })}>
                            OK / Pass Priority
                          </button>
                        )
                      ) : (
                        <button type="button" className="success" onClick={() => onDispatch({ type: 'RESOLVE_TOP_STACK', seatIdx: activeControlSeat })}>
                          Resolve
                        </button>
                      )
                    )}
                    {state.rulesMode === 'SANDBOX' && item.quickEffects.map((qe, qi) => (
                      <button key={qi} type="button" className="active-pill" onClick={() => runQuickEffect(item.controllerSeat, qe)}>
                        ⚡ {qe.label}
                      </button>
                    ))}
                    {item.triggerKey && (
                      <button
                        type="button"
                        className={isYielded ? 'active-pill' : ''}
                        onClick={() => onDispatch({ type: 'TOGGLE_YIELD_TRIGGER', seatIdx: activeControlSeat, triggerKey: item.triggerKey! })}
                      >
                        {isYielded ? '✓ Yield' : 'Yield'}
                      </button>
                    )}
                    {state.rulesMode === 'SANDBOX' && (
                      <button type="button" className="danger" onClick={() => onDispatch({ type: 'COUNTER_STACK_ITEM', seatIdx: activeControlSeat, stackId: item.id })}>
                        Counter
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 5. Docked Game Log & Chat */}
      <section className="rail-card is-log">
        <div className="rail-header">
          <span>Game Log &amp; Chat</span>
          <span style={{ fontSize: 10, color: 'var(--muted)' }}>Seq #{state.seq}</span>
        </div>
        <div className="rail-list">
          {[...state.log].reverse().slice(0, 45).map((entry, idx) => (
            <div key={`${entry.seq}_${entry.timestamp}_${idx}`} className={`log-row kind-${entry.kind}`}>
              <span style={{ color: '#64748b', marginRight: 5 }}>#{entry.seq}</span>
              {entry.message}
            </div>
          ))}
        </div>
        <form
          className="chat-form"
          onSubmit={e => {
            e.preventDefault();
            if (!chatText.trim()) return;
            onDispatch({ type: 'CHAT_MESSAGE', seatIdx: activeControlSeat, text: chatText.trim() });
            setChatText('');
          }}
        >
          <input
            value={chatText}
            onChange={e => setChatText(e.target.value)}
            placeholder="Table chat (e.g. 'In response...')..."
            maxLength={180}
          />
          <button type="submit" className="primary">Send</button>
        </form>
      </section>
    </aside>
  );
};
