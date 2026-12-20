import React from 'react';
import { FORMAT_RULES, type CardObject, type DerivedCardState, type GameAction, type GameState, type PlayerState, type TargetRef, type ZoneId } from '@mind-sculptor/engine';
import { getDisplayCardImg } from '../services/scryfall.js';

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

export interface DraggedCardInfo {
  cardId: string;
  seatIdx: number;
  fromZone: ZoneId;
}

interface BattlefieldProps {
  state: GameState;
  primarySeat: number;
  fourPodMode: 'focus' | 'grid';
  legalAttackerIds: Set<string>;
  legalBlockerIds: Set<string>;
  validTargetCardIds: Set<string>;
  validTargetPlayerSeats: Set<number>;
  draggingCard?: DraggedCardInfo | null;
  dropHoverKey?: string | null;
  onCardDragStart?: (e: React.DragEvent, info: DraggedCardInfo) => void;
  onCardDragEnd?: () => void;
  onDropHover?: (key: string | null) => void;
  onDropOnCard?: (dragged: DraggedCardInfo, targetCard: CardObject, targetSeat: number) => void;
  onDropOnPlayer?: (dragged: DraggedCardInfo, targetSeat: number) => void;
  onDropOnBattlefield?: (dragged: DraggedCardInfo, targetSeat: number) => void;
  onDropOnZone?: (dragged: DraggedCardInfo, targetSeat: number, zone: ZoneId) => void;
  onSelectTarget?: (target: TargetRef) => void;
  onInspect: (card: CardObject) => void;
  onCardHover?: (card: CardObject | null, clientX?: number) => void;
  onCardClick: (card: CardObject, seatIdx: number, e?: React.MouseEvent) => void;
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
  // CR 712.8: Always trust Layer-evaluated derived flags (so a Creature // Planeswalker DFC
  // like Ajani moves cleanly from Creatures to Walkers/Misc when transformed!)
  if (derived) {
    if (derived.isCreature) return 'creatures';
    if (derived.isLand) return 'lands';
    return 'misc';
  }
  const activeType = card.faces?.[card.activeFaceIndex || 0]?.typeLine || card.typeLine;
  if (/\bcreature\b/i.test(activeType)) return 'creatures';
  if (/\bland\b/i.test(activeType)) return 'lands';
  return 'misc';
}

function groupLaneCards(cards: CardObject[], state: GameState): CardGroup[] {
  const map = new Map<string, CardObject[]>();
  const order: string[] = [];
  for (const c of cards) {
    const d = state.derived.byCardId[c.id];
    const hasUniqueState =
      Boolean(c.attachedTo) ||
      c.damage > 0 ||
      Boolean(c.ptMod) ||
      Boolean(d?.isPlaneswalker) ||
      Boolean(c.faces && c.faces.length > 1) ||
      Boolean(state.combat.attackers[c.id]) ||
      Boolean(state.combat.blockers[c.id]) ||
      Object.keys(c.counters).length > 0;
    const key = hasUniqueState
      ? `solo:${c.id}`
      : `${(d?.name || c.name).toLowerCase()}|f${c.activeFaceIndex || 0}|${c.tapped ? '1' : '0'}`;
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
  draggingCard,
  dropHoverKey,
  onCardDragStart,
  onCardDragEnd,
  onDropHover,
  onDropOnCard,
  onDropOnPlayer,
  onDropOnBattlefield,
  onDropOnZone,
  onSelectTarget,
  onInspect,
  onCardHover,
  onCardClick,
  onCardContext,
  onZoneContext,
  onPlayerContext,
  onTableContext,
  onOpenZones,
  onDispatch
}) => {
  const seatCount = state.players.length;
  const isSolo = seatCount === 1;
  const is1v1 = seatCount === 2;
  const stageClass = isSolo
    ? 'battlefield-stage layout-solo'
    : is1v1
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
          FORMAT_RULES[state.format].hasCommander;

        const cmdDmgTotal = Object.values(player.commanderDamageTaken).reduce((a, b) => a + b, 0);

        const parseDragPayload = (e: React.DragEvent): DraggedCardInfo | null => {
          if (draggingCard) return draggingCard;
          try {
            const raw = e.dataTransfer.getData('application/x-mind-sculptor-card');
            if (raw) return JSON.parse(raw) as DraggedCardInfo;
          } catch {}
          return null;
        };

        const renderLane = (id: string, label: string, cards: CardObject[]) => {
          const groups = groupLaneCards(cards, state);
          const laneDropKey = `lane_${player.seatIdx}_${id}`;
          const canDropOnLane = Boolean(
            draggingCard &&
            (draggingCard.fromZone === 'hand' ||
              (draggingCard.fromZone === 'battlefield' &&
                player.seatIdx !== draggingCard.seatIdx &&
                state.step === 'DECLARE_ATTACKERS' &&
                legalAttackerIds.has(draggingCard.cardId)))
          );
          return (
            <div
              key={id}
              className={`bf-lane lane-${id} ${canDropOnLane ? 'is-drop-ready' : ''} ${dropHoverKey === laneDropKey ? 'is-drop-over' : ''}`}
              onDragOver={e => {
                if (!canDropOnLane) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dropHoverKey !== laneDropKey) onDropHover?.(laneDropKey);
              }}
              onDragLeave={e => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                if (dropHoverKey === laneDropKey) onDropHover?.(null);
              }}
              onDrop={e => {
                e.preventDefault();
                e.stopPropagation();
                onDropHover?.(null);
                const payload = parseDragPayload(e);
                if (payload) onDropOnBattlefield?.(payload, player.seatIdx);
              }}
            >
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

                const isCardDropReady = Boolean(
                  draggingCard &&
                  draggingCard.cardId !== top.id &&
                  ((draggingCard.fromZone === 'battlefield' &&
                    player.seatIdx === draggingCard.seatIdx &&
                    d?.isCreature &&
                    /\bequipment\b/i.test(state.cards[draggingCard.cardId]?.typeLine || '')) ||
                    (draggingCard.fromZone === 'battlefield' &&
                      state.step === 'DECLARE_BLOCKERS' &&
                      legalBlockerIds.has(draggingCard.cardId) &&
                      state.combat.attackers[top.id]?.targetSeat === draggingCard.seatIdx))
                );

                return (
                  <div
                    key={group.key}
                    className="card-group"
                    style={extraCount > 0 && !top.tapped ? { paddingRight: extraCount * 8 } : undefined}
                  >
                    {Array.from({ length: extraCount }, (_, idx) => {
                      const under = group.cards[idx + 1] || top;
                      const underImg = getDisplayCardImg(under);
                      return (
                        <div
                          key={`stack_${under.id}_${idx}`}
                          className={`card-stack-layer ${top.tapped ? 'is-tapped' : ''}`}
                          style={{ left: (idx + 1) * 10, zIndex: 2 - idx, pointerEvents: 'auto', cursor: 'pointer' }}
                          title={`Click to ${under.tapped ? 'untap' : 'tap'} 1 ${d?.name || under.name} (${group.cards.length} in stack)`}
                          onClick={e => {
                            e.stopPropagation();
                            onCardClick(under, player.seatIdx, e);
                          }}
                        >
                          {underImg && <img src={underImg} alt="" draggable={false} />}
                        </div>
                      );
                    })}
                    <div
                      data-card-id={top.id}
                      draggable={player.seatIdx === primarySeat}
                      className={
                        'card-tile' +
                        (top.tapped ? ' is-tapped' : '') +
                        (isAtk ? ' is-attacking' : '') +
                        (isBlk ? ' is-blocking' : '') +
                        (canAtk ? ' is-can-attack' : '') +
                        (canBlk ? ' is-can-block' : '') +
                        (isValidTgt ? ' is-valid-target' : '') +
                        (top.isCommander ? ' is-commander' : '') +
                        (draggingCard?.cardId === top.id ? ' is-dragging' : '') +
                        (isCardDropReady ? ' is-drop-ready' : '') +
                        (dropHoverKey === `card_${top.id}` ? ' is-drop-over' : '')
                      }
                      style={{ zIndex: 3 }}
                      onDragStart={e => {
                        onCardDragStart?.(e, { cardId: top.id, seatIdx: player.seatIdx, fromZone: 'battlefield' });
                      }}
                      onDragEnd={() => onCardDragEnd?.()}
                      onDragOver={e => {
                        if (!draggingCard || draggingCard.cardId === top.id) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        const ck = `card_${top.id}`;
                        if (dropHoverKey !== ck) onDropHover?.(ck);
                      }}
                      onDragLeave={e => {
                        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                        if (dropHoverKey === `card_${top.id}`) onDropHover?.(null);
                      }}
                      onDrop={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        onDropHover?.(null);
                        const payload = parseDragPayload(e);
                        if (payload && payload.cardId !== top.id) {
                          onDropOnCard?.(payload, top, player.seatIdx);
                        }
                      }}
                      onMouseEnter={e => {
                        onInspect(top);
                        onCardHover?.(top, e.clientX);
                      }}
                      onMouseLeave={() => onCardHover?.(null)}
                      onClick={e => {
                        if (isValidTgt && onSelectTarget) {
                          onSelectTarget({ kind: 'card', id: top.id, seatIdx: player.seatIdx, label: d?.name || top.name });
                          return;
                        }
                        onCardClick(top, player.seatIdx, e);
                      }}
                      onContextMenu={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        onCardContext(e, top, player.seatIdx);
                      }}
                      title={
                        d?.isPlaneswalker
                          ? `${d.name} (Loyalty ${d.loyalty}) — Click or Right-click to activate loyalty abilities`
                          : group.cards.length > 1 && (d ? d.isLand : /\bland\b/i.test(top.faces?.[top.activeFaceIndex || 0]?.typeLine || top.typeLine))
                          ? `${d?.name || top.name} (×${group.cards.length}) — Click to ${top.tapped ? 'untap' : 'tap'} 1 individual land • Right-click for menu`
                          : `${d?.name || top.name} — Click to tap/act, Drag to move/equip/attack, Right-click for menu`
                      }
                    >
                      {(() => {
                        const topImg = getDisplayCardImg(top);
                        return topImg ? (
                          <img src={topImg} alt={d?.name || top.name} draggable={false} />
                        ) : (
                          <div className="card-fallback">
                            <strong>{d?.name || top.name}</strong>
                            <span style={{ color: 'var(--muted)' }}>{d?.typeLine || top.typeLine}</span>
                          </div>
                        );
                      })()}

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
                      {d && !d.hasPT && d.isPlaneswalker && (
                        <span className="card-pt" style={{ borderColor: '#f59e0b', color: '#fde68a' }} title={`Loyalty: ${d.loyalty}`}>
                          ♦ {d.loyalty}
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
              className={`seat-header ${validTargetPlayerSeats.has(player.seatIdx) ? 'is-valid-target-header' : ''} ${dropHoverKey === `player_${player.seatIdx}` ? 'is-drop-over' : ''}`}
              data-seat-header={player.seatIdx}
              onDragOver={e => {
                if (!draggingCard) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const pk = `player_${player.seatIdx}`;
                if (dropHoverKey !== pk) onDropHover?.(pk);
              }}
              onDragLeave={e => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                if (dropHoverKey === `player_${player.seatIdx}`) onDropHover?.(null);
              }}
              onDrop={e => {
                e.preventDefault();
                e.stopPropagation();
                onDropHover?.(null);
                const payload = parseDragPayload(e);
                if (payload) onDropOnPlayer?.(payload, player.seatIdx);
              }}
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
              </div>

              <div className="player-counter-bar" aria-label={`${player.name} counters`}>
                {([
                  { key: 'energy', icon: '⚡', label: 'Energy', cls: 'is-energy', tip: 'Energy Counters ({E})' },
                  { key: 'poison', icon: '☣️', label: 'Poison', cls: 'is-poison', tip: 'Poison Counters (10+ loses the game)' },
                  { key: 'experience', icon: '⭐', label: 'Exp', cls: 'is-exp', tip: 'Experience Counters' },
                  { key: 'rad', icon: '☢️', label: 'Rad', cls: 'is-rad', tip: 'Rad Counters' }
                ] as const).map(c => {
                  const val = player.counters[c.key] || 0;
                  const canEdit = state.rulesMode !== 'STRICT';
                  return (
                    <span
                      key={c.key}
                      className={`player-counter-pill ${c.cls} ${val > 0 ? 'is-nonzero' : 'is-zero'} ${canEdit ? 'is-editable' : ''}`}
                      title={canEdit ? `${c.tip}: ${val} (Click +1 · Right-click -1)` : `${c.tip}: ${val}`}
                      onClick={e => {
                        if (!canEdit) return;
                        e.stopPropagation();
                        onDispatch({ type: 'ADD_PLAYER_COUNTERS', seatIdx: primarySeat, targetSeat: player.seatIdx, counterType: c.key, amount: 1 });
                      }}
                      onContextMenu={e => {
                        if (!canEdit) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (val > 0) {
                          onDispatch({ type: 'ADD_PLAYER_COUNTERS', seatIdx: primarySeat, targetSeat: player.seatIdx, counterType: c.key, amount: -1 });
                        }
                      }}
                    >
                      <span className="pc-icon">{c.icon}</span>
                      <span className="pc-label">{c.label}</span>
                      <strong className="pc-val">{val}</strong>
                    </span>
                  );
                })}
                {Object.entries(player.counters)
                  .filter(([k, v]) => v > 0 && !['poison', 'energy', 'experience', 'rad'].includes(k))
                  .map(([k, v]) => (
                    <span key={k} className="player-counter-pill is-nonzero" title={`${k} counters: ${v}`}>
                      <span className="pc-label">{k}</span>
                      <strong className="pc-val">{v}</strong>
                    </span>
                  ))}
                {player.hasCitysBlessing && (
                  <span className="player-counter-pill is-exp is-nonzero" title="City's Blessing (Ascend — CR 702.131, permanent for rest of game)">
                    <span className="pc-icon">🏛️</span>
                    <span className="pc-label">Blessing</span>
                  </span>
                )}
                {cmdDmgTotal > 0 && (
                  <span className="player-counter-pill is-poison is-nonzero" title={`Total Commander Combat Damage Taken: ${cmdDmgTotal}`}>
                    <span className="pc-icon">⚔️</span>
                    <span className="pc-label">Cmd</span>
                    <strong className="pc-val">{cmdDmgTotal}</strong>
                  </span>
                )}
              </div>

              <div className="life-controls">
                {state.rulesMode !== 'STRICT' ? (
                  <>
                    <button type="button" onClick={() => onDispatch({ type: 'ADJUST_LIFE', seatIdx: primarySeat, targetSeat: player.seatIdx, delta: -5 })}>-5</button>
                    <button type="button" onClick={() => onDispatch({ type: 'ADJUST_LIFE', seatIdx: primarySeat, targetSeat: player.seatIdx, delta: -1 })}>-</button>
                    <span className="life-val">{player.life}</span>
                    <button type="button" onClick={() => onDispatch({ type: 'ADJUST_LIFE', seatIdx: primarySeat, targetSeat: player.seatIdx, delta: 1 })}>+</button>
                    <button type="button" onClick={() => onDispatch({ type: 'ADJUST_LIFE', seatIdx: primarySeat, targetSeat: player.seatIdx, delta: 5 })}>+5</button>
                  </>
                ) : (
                  <span className="life-val" title="Life total (enforced by rules)">❤️ {player.life}</span>
                )}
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

              {/* Visual Tabletop Zone Piles Column (Command Zone on top, then Library, Graveyard, Exile) */}
              <div className="seat-zones-col">
                {([...(showCommandPile ? (['command'] as const) : []), 'library', 'graveyard', 'exile'] as const).map(zoneId => {
                  const zoneKey = `zone_${player.seatIdx}_${zoneId}`;
                  const isOwnDrop = Boolean(draggingCard && draggingCard.seatIdx === player.seatIdx && state.rulesMode !== 'STRICT');
                  const bgCard =
                    zoneId === 'graveyard' ? topGyCard :
                    zoneId === 'exile' ? topExileCard :
                    zoneId === 'command' ? topCmdCard : null;
                  const title =
                    zoneId === 'library' ? 'LIB' :
                    zoneId === 'graveyard' ? 'GY' :
                    zoneId === 'exile' ? 'EXILE' : '👑 CMD';
                  const countText =
                    zoneId === 'command'
                      ? (player.commanderTax > 0 ? `${player.zones.command.length} (+${player.commanderTax})` : String(player.zones.command.length))
                      : String(player.zones[zoneId].length);
                  const isHiddenLib = zoneId === 'library' && state.rulesMode === 'STRICT';
                  const tooltip = isHiddenLib
                    ? `${isPrimary ? 'Your' : `${player.name}'s`} Library (${player.zones.library.length} cards — Hidden in Strict mode)`
                    : !isPrimary && state.rulesMode === 'STRICT'
                    ? `Click to inspect ${player.name}'s ${title} (Read-Only)`
                    : zoneId === 'command'
                    ? `${topCmdCard ? `Command Zone: ${topCmdCard.name} (Tax +${player.commanderTax})` : `Command Zone (Tax +${player.commanderTax})`} • Click to view/cast • Right-click to Cast Commander`
                    : zoneId === 'library'
                    ? 'Left-click to Draw 1 • Right-click for Search Library / Scry / Shuffle • Drag card here for Top of Library'
                    : zoneId === 'graveyard'
                    ? `${topGyCard ? `Graveyard (Top: ${topGyCard.name})` : 'Graveyard'} • Drag card here to discard/destroy • Right-click for actions`
                    : `${topExileCard ? `Exile (Top: ${topExileCard.name})` : 'Exile'} • Drag card here to exile • Right-click for actions`;

                  return (
                    <button
                      key={zoneId}
                      type="button"
                      className={`zone-pile is-${zoneId} ${isOwnDrop ? 'is-drop-ready' : ''} ${dropHoverKey === zoneKey ? 'is-drop-over' : ''}`}
                      style={isHiddenLib ? { cursor: 'default', opacity: 0.9 } : undefined}
                      onClick={() => {
                        if (isHiddenLib) return;
                        if (zoneId === 'library' && isPrimary) {
                          onDispatch({ type: 'DRAW_CARD', seatIdx: player.seatIdx, count: 1 });
                          return;
                        }
                        onOpenZones(player.seatIdx, zoneId);
                      }}
                      onContextMenu={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        onZoneContext?.(e, player.seatIdx, zoneId);
                      }}
                      onDragOver={e => {
                        if (!isOwnDrop) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        if (dropHoverKey !== zoneKey) onDropHover?.(zoneKey);
                      }}
                      onDragLeave={e => {
                        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                        if (dropHoverKey === zoneKey) onDropHover?.(null);
                      }}
                      onDrop={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        onDropHover?.(null);
                        const payload = parseDragPayload(e);
                        if (payload) onDropOnZone?.(payload, player.seatIdx, zoneId);
                      }}
                      onMouseEnter={e => {
                        if (bgCard) {
                          onInspect(bgCard);
                          onCardHover?.(bgCard, e.clientX);
                        }
                      }}
                      onMouseLeave={() => onCardHover?.(null)}
                      title={tooltip}
                    >
                      {bgCard && getDisplayCardImg(bgCard) && (
                        <img className="zone-pile-bg" src={getDisplayCardImg(bgCard)} alt="" draggable={false} />
                      )}
                      <div className="zone-pile-info">
                        <span className="zone-pile-title">{title}</span>
                        <span className="zone-pile-count">{countText}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
};
