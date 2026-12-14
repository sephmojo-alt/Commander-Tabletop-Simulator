import React from 'react';
import type { CardObject, DerivedCardState, GameAction, GameState, PlayerState, TargetRef, ZoneId } from '@mind-sculptor/engine';

const KW_ICON: Record<string, string> = {
  Flying: '✈️',
  Reach: '🏹',
  'First strike': '⚡',
  'Double strike': '⚡⚡',
  Deathtouch: '☠️',
  Lifelink: '❤️',
  Trample: '🦶',
  Vigilance: '🛡️',
  Haste: '💨',
  Menace: '👥',
  Defender: '🧱',
  Indestructible: '∞',
  Hexproof: '🔷',
  Infect: '☣️',
  Toxic: '☣️',
  Prowess: '🔥'
};

interface BattlefieldProps {
  state: GameState;
  primarySeat: number;
  fourPodMode: 'focus' | 'grid';
  legalAttackerIds: Set<string>;
  legalBlockerIds: Set<string>;
  validTargetCardIds: Set<string>;
  validTargetPlayerSeats: Set<number>;
  onSelectTarget?: (target: TargetRef) => void;
  onInspect: (card: CardObject) => void;
  onCardClick: (card: CardObject, seatIdx: number) => void;
  onCardContext: (e: React.MouseEvent, card: CardObject, seatIdx: number) => void;
  onZoneContext?: (e: React.MouseEvent, seatIdx: number, zone: ZoneId) => void;
  onPlayerContext?: (e: React.MouseEvent, seatIdx: number) => void;
  onTableContext?: (e: React.MouseEvent, seatIdx: number) => void;
  onOpenZones: (seatIdx: number, tab: ZoneId) => void;
  onDispatch: (action: GameAction) => void;
}

interface CardGroup {
  key: string;
  cards: CardObject[];
}

function classifyLane(card: CardObject, derived?: DerivedCardState): 'creatures' | 'misc' | 'lands' {
  if (derived?.isCreature || /\bcreature\b/i.test(card.typeLine)) return 'creatures';
  if (derived?.isLand || /\bland\b/i.test(card.typeLine)) return 'lands';
  return 'misc';
}

function groupLaneCards(cards: CardObject[], state: GameState): CardGroup[] {
  const map = new Map<string, CardObject[]>();
  const order: string[] = [];
  for (const c of cards) {
    const hasUniqueState =
      Boolean(c.attachedTo) ||
      c.damage > 0 ||
      Boolean(c.ptMod) ||
      Boolean(state.combat.attackers[c.id]) ||
      Boolean(state.combat.blockers[c.id]) ||
      Object.keys(c.counters).length > 0;
    const key = hasUniqueState
      ? `solo:${c.id}`
      : `${c.name.toLowerCase()}|${c.tapped ? '1' : '0'}`;
    if (!map.has(key)) {
      map.set(key, []);
      order.push(key);
    }
    map.get(key)!.push(c);
  }
  return order.map(key => ({ key, cards: map.get(key)! }));
}

export const Battlefield: React.FC<BattlefieldProps> = ({
  state,
  primarySeat,
  fourPodMode,
  legalAttackerIds,
  legalBlockerIds,
  validTargetCardIds,
  validTargetPlayerSeats,
  onSelectTarget,
  onInspect,
  onCardClick,
  onCardContext,
  onZoneContext,
  onPlayerContext,
  onTableContext,
  onOpenZones,
  onDispatch
}) => {
  const seatCount = state.players.length;
  const is1v1 = seatCount === 2;
  const stageClass = is1v1
    ? 'battlefield-stage layout-1v1'
    : (fourPodMode === 'focus' ? 'battlefield-stage layout-4pod-focus' : 'battlefield-stage layout-4pod-grid');

  // Order seats so opponents appear on top and `primarySeat` appears on bottom!
  const orderedSeats: PlayerState[] = [];
  if (is1v1) {
    const opp = state.players.find(p => p.seatIdx !== primarySeat) || state.players[1];
    const me = state.players[primarySeat] || state.players[0];
    if (opp) orderedSeats.push(opp);
    if (me) orderedSeats.push(me);
  } else {
    state.players.forEach(p => {
      if (p.seatIdx !== primarySeat) orderedSeats.push(p);
    });
    if (state.players[primarySeat]) orderedSeats.push(state.players[primarySeat]);
  }

  return (
    <div className={stageClass}>
      {orderedSeats.map(player => {
        const isPrimary = player.seatIdx === primarySeat;
        const isTurn = state.activeSeat === player.seatIdx;
        const hasPrio = state.priority.holderSeat === player.seatIdx;
        const mirrorTop = is1v1 && !isPrimary;

        const bfCards = player.zones.battlefield
          .map(cid => state.cards[cid])
          .filter(Boolean);

        const creatures = bfCards.filter(c => classifyLane(c, state.derived.byCardId[c.id]) === 'creatures');
        const misc = bfCards.filter(c => classifyLane(c, state.derived.byCardId[c.id]) === 'misc');
        const lands = bfCards.filter(c => classifyLane(c, state.derived.byCardId[c.id]) === 'lands');

        const topGyCard = player.zones.graveyard.length
          ? state.cards[player.zones.graveyard[player.zones.graveyard.length - 1]]
          : null;
        const topExileCard = player.zones.exile.length
          ? state.cards[player.zones.exile[player.zones.exile.length - 1]]
          : null;
        const topCmdCard = player.zones.command.length
          ? state.cards[player.zones.command[0]]
          : null;
        const showCommandPile =
          player.zones.command.length > 0 ||
          state.format === 'COMMANDER_4' ||
          state.format === 'COMMANDER_1V1';

        const cmdDmgTotal = Object.values(player.commanderDamageTaken).reduce((a, b) => a + b, 0);

        const renderLane = (id: string, label: string, cards: CardObject[]) => {
          const groups = groupLaneCards(cards, state);
          return (
            <div key={id} className={`bf-lane lane-${id}`}>
              <span className="bf-lane-label">{label}</span>
              {groups.map(group => {
                const top = group.cards[0];
                const d = state.derived.byCardId[top.id];
                const isAtk = Boolean(state.combat.attackers[top.id]);
                const isBlk = Boolean(state.combat.blockers[top.id]);
                const canAtk = legalAttackerIds.has(top.id) && !isAtk;
                const canBlk = legalBlockerIds.has(top.id) && !isBlk;
                const isValidTgt = validTargetCardIds.has(top.id);
                const isBuffed = Boolean(d?.hasPT && ((d.basePower !== null && (d.power || 0) > d.basePower) || (d.baseToughness !== null && (d.toughness || 0) > d.baseToughness)));
                const isDebuffed = Boolean(d?.hasPT && ((d.basePower !== null && (d.power || 0) < d.basePower) || (d.baseToughness !== null && (d.toughness || 0) < d.baseToughness) || (d.damage || 0) > 0));
                const counterPairs = Object.entries(top.counters).filter(([, n]) => n > 0);
                const extraCount = Math.min(group.cards.length - 1, 3);

                return (
                  <div
                    key={group.key}
                    className="card-group"
                    style={extraCount > 0 && !top.tapped ? { paddingRight: extraCount * 8 } : undefined}
                  >
                    {!top.tapped &&
                      Array.from({ length: extraCount }, (_, idx) => {
                        const under = group.cards[idx + 1] || top;
                        return (
                          <div
                            key={`stack_${idx}`}
                            className="card-stack-layer"
                            style={{ left: (idx + 1) * 8, zIndex: 1 - idx }}
                            aria-hidden="true"
                          >
                            {under.img && <img src={under.img} alt="" />}
                          </div>
                        );
                      })}
                    <div
                      data-card-id={top.id}
                      className={
                        'card-tile' +
                        (top.tapped ? ' is-tapped' : '') +
                        (isAtk ? ' is-attacking' : '') +
                        (isBlk ? ' is-blocking' : '') +
                        (canAtk ? ' is-can-attack' : '') +
                        (canBlk ? ' is-can-block' : '') +
                        (isValidTgt ? ' is-valid-target' : '') +
                        (top.isCommander ? ' is-commander' : '')
                      }
                      style={{ zIndex: 3 }}
                      onMouseEnter={() => onInspect(top)}
                      onClick={() => {
                        if (isValidTgt && onSelectTarget) {
                          onSelectTarget({ kind: 'card', id: top.id, seatIdx: player.seatIdx, label: d?.name || top.name });
                          return;
                        }
                        onCardClick(top, player.seatIdx);
                      }}
                      onContextMenu={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        onCardContext(e, top, player.seatIdx);
                      }}
                      title={`${d?.name || top.name} — Click to tap/act, Right-click for menu`}
                    >
                      {top.img ? (
                        <img src={top.img} alt={d?.name || top.name} />
                      ) : (
                        <div className="card-fallback">
                          <strong>{d?.name || top.name}</strong>
                          <span style={{ color: 'var(--muted)' }}>{d?.typeLine || top.typeLine}</span>
                        </div>
                      )}

                      {group.cards.length > 1 && (
                        <span className="card-stack-badge">&times;{group.cards.length}</span>
                      )}

                      {counterPairs.length > 0 && (
                        <div className="card-ctrs">
                          {counterPairs.map(([ck, val]) => (
                            <span key={ck} className={`card-ctr-chip ${ck === '-1/-1' ? 'minus' : ''}`}>
                              {ck === '+1/+1' ? `+${val}/+${val}` : ck === '-1/-1' ? `-${val}/-${val}` : `${ck}:${val}`}
                            </span>
                          ))}
                        </div>
                      )}

                      {d && d.keywords.length > 0 && (
                        <div className="card-kws" title={d.keywords.join(', ')}>
                          {d.keywords.slice(0, 4).map(kw => (
                            <span key={kw} className="card-kw-pip">{KW_ICON[kw] || kw.slice(0, 3)}</span>
                          ))}
                        </div>
                      )}

                      {d && d.hasPT && (
                        <span className={`card-pt ${isDebuffed ? 'debuffed' : isBuffed ? 'buffed' : ''}`}>
                          {d.power}/{d.toughness}{d.damage > 0 ? `(-${d.damage})` : ''}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        };

        const frontlineRow = renderLane('creatures', 'Creatures', creatures);
        const backlineRow = (
          <div key="backline" className="bf-backline">
            {renderLane('lands', 'Lands', lands)}
            {renderLane('misc', 'Artifacts / Enchantments / Walkers', misc)}
          </div>
        );

        return (
          <section
            key={player.seatIdx}
            className={
              'seat-panel' +
              (isPrimary ? ' is-primary' : '') +
              (isTurn ? ' is-active-turn' : '') +
              (hasPrio ? ' has-priority' : '') +
              (player.lost ? ' is-lost' : '')
            }
            onContextMenu={e => {
              e.preventDefault();
              e.stopPropagation();
              onTableContext?.(e, player.seatIdx);
            }}
          >
            <div
              className={`seat-header ${validTargetPlayerSeats.has(player.seatIdx) ? 'is-valid-target-header' : ''}`}
              data-seat-header={player.seatIdx}
              onClick={() => {
                if (validTargetPlayerSeats.has(player.seatIdx) && onSelectTarget) {
                  onSelectTarget({ kind: 'player', seatIdx: player.seatIdx, label: player.name });
                }
              }}
              onContextMenu={e => {
                e.preventDefault();
                e.stopPropagation();
                onPlayerContext?.(e, player.seatIdx);
              }}
            >
              <div className="seat-title">
                <span>S{player.seatIdx + 1}: {player.name}</span>
                {player.isAI && <span className="badge accent">AI</span>}
                {isTurn && <span className="badge live">TURN</span>}
                {hasPrio && <span className="badge accent">PRIO</span>}
                {player.lost && <span className="badge warn">LOST</span>}
                {(player.counters.poison || 0) > 0 && <span className="badge warn">☣️ {player.counters.poison}</span>}
                {cmdDmgTotal > 0 && <span className="badge warn">⚔️ Cmd: {cmdDmgTotal}</span>}
              </div>

              <div className="life-controls">
                <button type="button" onClick={() => onDispatch({ type: 'ADJUST_LIFE', seatIdx: primarySeat, targetSeat: player.seatIdx, delta: -5 })}>-5</button>
                <button type="button" onClick={() => onDispatch({ type: 'ADJUST_LIFE', seatIdx: primarySeat, targetSeat: player.seatIdx, delta: -1 })}>-</button>
                <span className="life-val">{player.life}</span>
                <button type="button" onClick={() => onDispatch({ type: 'ADJUST_LIFE', seatIdx: primarySeat, targetSeat: player.seatIdx, delta: 1 })}>+</button>
                <button type="button" onClick={() => onDispatch({ type: 'ADJUST_LIFE', seatIdx: primarySeat, targetSeat: player.seatIdx, delta: 5 })}>+5</button>
              </div>

              <div className="seat-zone-pills">
                <span className="badge">🃏 Hand {player.zones.hand.length}</span>
              </div>
            </div>

            <div className="seat-board-body">
              <div className="seat-lanes">
                {mirrorTop ? (
                  <>
                    {backlineRow}
                    {frontlineRow}
                  </>
                ) : (
                  <>
                    {frontlineRow}
                    {backlineRow}
                  </>
                )}
              </div>

              {/* Visual Tabletop Zone Piles Column (Library, Graveyard, Exile, Command) */}
              <div className="seat-zones-col">
                <button
                  type="button"
                  className="zone-pile is-library"
                  onClick={() => onOpenZones(player.seatIdx, 'library')}
                  onContextMenu={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    onZoneContext?.(e, player.seatIdx, 'library');
                  }}
                  title="Click to search Library • Right-click for Library actions (Draw, Scry, Surveil, Shuffle, Mill)"
                >
                  <div className="zone-pile-info">
                    <span className="zone-pile-title">LIB</span>
                    <span className="zone-pile-count">{player.zones.library.length}</span>
                  </div>
                </button>

                <button
                  type="button"
                  className="zone-pile is-graveyard"
                  onClick={() => onOpenZones(player.seatIdx, 'graveyard')}
                  onContextMenu={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    onZoneContext?.(e, player.seatIdx, 'graveyard');
                  }}
                  onMouseEnter={() => {
                    if (topGyCard) onInspect(topGyCard);
                  }}
                  title={topGyCard ? `Graveyard (Top: ${topGyCard.name}) • Right-click for actions` : 'Graveyard (Empty) • Right-click for actions'}
                >
                  {topGyCard?.img && <img className="zone-pile-bg" src={topGyCard.img} alt="" />}
                  <div className="zone-pile-info">
                    <span className="zone-pile-title">GY</span>
                    <span className="zone-pile-count">{player.zones.graveyard.length}</span>
                  </div>
                </button>

                <button
                  type="button"
                  className="zone-pile is-exile"
                  onClick={() => onOpenZones(player.seatIdx, 'exile')}
                  onContextMenu={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    onZoneContext?.(e, player.seatIdx, 'exile');
                  }}
                  onMouseEnter={() => {
                    if (topExileCard) onInspect(topExileCard);
                  }}
                  title={topExileCard ? `Exile (Top: ${topExileCard.name}) • Right-click for actions` : 'Exile (Empty) • Right-click for actions'}
                >
                  {topExileCard?.img && <img className="zone-pile-bg" src={topExileCard.img} alt="" />}
                  <div className="zone-pile-info">
                    <span className="zone-pile-title">EXILE</span>
                    <span className="zone-pile-count">{player.zones.exile.length}</span>
                  </div>
                </button>

                {showCommandPile && (
                  <button
                    type="button"
                    className="zone-pile is-command"
                    onClick={() => onOpenZones(player.seatIdx, 'command')}
                    onContextMenu={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      onZoneContext?.(e, player.seatIdx, 'command');
                    }}
                    onMouseEnter={() => {
                      if (topCmdCard) onInspect(topCmdCard);
                    }}
                    title={`Command Zone (Tax +${player.commanderTax}) • Right-click for actions`}
                  >
                    {topCmdCard?.img && <img className="zone-pile-bg" src={topCmdCard.img} alt="" />}
                    <div className="zone-pile-info">
                      <span className="zone-pile-title">CMD</span>
                      <span className="zone-pile-count">
                        {player.zones.command.length}
                        {player.commanderTax > 0 ? ` (+${player.commanderTax})` : ''}
                      </span>
                    </div>
                  </button>
                )}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
};
