import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  compileCardDSL,
  FORMAT_RULES,
  getActivatableAbilities,
  getLegalAttackerIds,
  getLegalBlockerIds,
  getLegalTargetsForCard,
  getLegalTargetsForRequirement,
  getPlayableHandCardIds,
  TURN_STEPS,
  type ActivatableAbilityStatus,
  type CardObject,
  type GameFormat,
  type ManaType,
  type MatchBestOf,
  type ModalSpellOption,
  type QueuedTrigger,
  type StackItem,
  type StepId,
  type TargetRef,
  type ZoneId
} from '@mind-sculptor/engine';
import { Battlefield, type DraggedCardInfo } from './components/Battlefield.js';
import { LobbyView } from './components/LobbyView.js';
import {
  BugReporterModal,
  ChoicePromptModal,
  DeckbuilderModal,
  HandChoiceModal,
  MatchControlModal,
  ModalSpellPickerModal,
  OpeningHandModal,
  SandboxModal,
  ScrySurveilModal,
  TokenCreatorModal,
  TutorLibraryModal,
  ZoneDrawerModal
} from './components/Modals.js';
import { RightRail } from './components/RightRail.js';
import { getMetaDecksForFormat } from './data/metaDecks.js';
import { fetchScryfallDeck, getDisplayCardImg, parseDecklistText, subscribeTokenArt } from './services/scryfall.js';
import { isSoundEnabled, toggleSound } from './services/sound.js';
import { useGameController } from './store/useGameController.js';

const STEP_SHORT: Record<StepId, string> = {
  UNTAP: 'Untap',
  UPKEEP: 'Upk',
  DRAW: 'Draw',
  MAIN_1: 'M1',
  BEGIN_COMBAT: 'Cbt',
  DECLARE_ATTACKERS: 'Atk',
  DECLARE_BLOCKERS: 'Blk',
  FIRST_STRIKE_DAMAGE: 'FS',
  COMBAT_DAMAGE: 'Dmg',
  END_COMBAT: 'EC',
  MAIN_2: 'M2',
  END_STEP: 'End',
  CLEANUP: 'Cln'
};

const MANA_META: Array<{ key: ManaType; cls: string; label: string; svg: React.ReactNode }> = [
  {
    key: 'W',
    cls: 'w',
    label: 'White',
    svg: (
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none">
        <circle cx="12" cy="12" r="4.5" fill="currentColor" />
        <path d="M12 1.8v3.1M12 19.1v3.1M1.8 12h3.1M19.1 12h3.1M4.8 4.8l2.2 2.2M17 17l2.2 2.2M19.2 4.8L17 7M7 17l-2.2 2.2" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
      </svg>
    )
  },
  {
    key: 'U',
    cls: 'u',
    label: 'Blue',
    svg: (
      <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
        <path d="M12 2.5C12 2.5 5.5 10.3 5.5 15a6.5 6.5 0 0 0 13 0C18.5 10.3 12 2.5 12 2.5z" />
      </svg>
    )
  },
  {
    key: 'B',
    cls: 'b',
    label: 'Black',
    svg: (
      <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
        <path d="M12 3C7.6 3 4.5 6 4.5 10c0 2.5 1.2 4.6 3 5.7V19a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-3.3c1.8-1.1 3-3.2 3-5.7 0-4-3.1-7-7.5-7zm-2.8 8.3a1.6 1.6 0 1 1 0-3.2 1.6 1.6 0 0 1 0 3.2zm5.6 0a1.6 1.6 0 1 1 0-3.2 1.6 1.6 0 0 1 0 3.2zM10.5 16h3v2h-3v-2z" />
      </svg>
    )
  },
  {
    key: 'R',
    cls: 'r',
    label: 'Red',
    svg: (
      <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
        <path d="M13.5 2.3c.6 3.1-1.2 5.2-2.7 6.8-1.5 1.6-2.8 3.2-2.8 5.5A4 4 0 0 0 12 18.6c2.5 0 4.5-2 4.5-4.8 0-2.5-1.3-4.6-2.1-5.8 2.6 1.4 4.6 4.2 4.6 7.5 0 3.9-3.1 6.7-7 6.7S5 19.4 5 15.2c0-3.8 2.6-6.9 4.9-9.1 1.6-1.5 2.9-2.6 3.6-3.8z" />
      </svg>
    )
  },
  {
    key: 'G',
    cls: 'g',
    label: 'Green',
    svg: (
      <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
        <path d="M12 2.5a5.2 5.2 0 0 0-5.1 4.5 4.2 4.2 0 0 0-2.4 3.8c0 2.3 1.9 4.2 4.2 4.2h1.9v4.2l-2.1 1.8h7l-2.1-1.8V15h1.9a4.2 4.2 0 0 0 4.2-4.2c0-1.7-1-3.1-2.4-3.8A5.2 5.2 0 0 0 12 2.5z" />
      </svg>
    )
  },
  {
    key: 'C',
    cls: 'c',
    label: 'Colorless',
    svg: (
      <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
        <path d="M12 2.2 20.2 12 12 21.8 3.8 12 12 2.2zm0 4.5L7.6 12 12 17.3 16.4 12 12 6.7z" />
      </svg>
    )
  }
];

type AppContextMenuPayload =
  | { kind: 'card'; card: CardObject; seatIdx: number }
  | { kind: 'zone'; seatIdx: number; zone: ZoneId }
  | { kind: 'player'; seatIdx: number }
  | { kind: 'stack'; item: StackItem }
  | { kind: 'mana'; manaType: ManaType; label: string }
  | { kind: 'step'; step: StepId }
  | { kind: 'table'; seatIdx: number };

type AppContextMenu = AppContextMenuPayload & { x: number; y: number };

interface ArrowLine {
  key: string;
  d: string;
  cls: string;
  marker: string;
}

export const App: React.FC = () => {
  const ctrl = useGameController();
  const [railOpen, setRailOpen] = useState(true);
  const [fourPodMode, setFourPodMode] = useState<'focus' | 'grid'>('focus');
  const [inspectedCard, setInspectedCard] = useState<CardObject | null>(null);
  const [hoveredStackId, setHoveredStackId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<AppContextMenu | null>(null);
  const openCtxAt = (e: React.MouseEvent, payload: AppContextMenuPayload) => {
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 255));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 360));
    setCtxMenu({ ...payload, x, y });
  };
  const [modal, setModal] = useState<null | { kind: 'deck' | 'sandbox' | 'bug' | 'token' | 'match'; card?: CardObject } | { kind: 'zones'; seatIdx: number; tab: ZoneId }>(null);
  const [dismissedMatchKey, setDismissedMatchKey] = useState<string | null>(null);
  const [startingMatch, setStartingMatch] = useState(false);
  const [pendingCast, setPendingCast] = useState<{ card: CardObject; targets: TargetRef[]; chosenModeIdx?: number } | null>(null);
  const [pendingAbility, setPendingAbility] = useState<{ card: CardObject; abilityIdx: number; label: string; targets: TargetRef[] } | null>(null);
  const [pendingTrigger, setPendingTrigger] = useState<{ tr: QueuedTrigger; targets: TargetRef[] } | null>(null);
  const [pendingModalSpell, setPendingModalSpell] = useState<{ card: CardObject; options: ModalSpellOption[] } | null>(null);
  const [pendingBlockerId, setPendingBlockerId] = useState<string | null>(null);
  const [draggingCard, setDraggingCard] = useState<DraggedCardInfo | null>(null);
  const draggingCardRef = useRef<DraggedCardInfo | null>(null);
  const [dropHoverKey, setDropHoverKey] = useState<string | null>(null);
  const [dismissedPromptIds, setDismissedPromptIds] = useState<Set<string>>(() => new Set());
  const [soundOn, setSoundOn] = useState<boolean>(() => isSoundEnabled());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => Boolean(typeof document !== 'undefined' && document.fullscreenElement));
  const [hoverZoomEnabled, setHoverZoomEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('mindsculptor_hover_zoom');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [hoverPreview, setHoverPreview] = useState<{ card: CardObject; side: 'left' | 'right'; force?: boolean } | null>(null);
  const [, setTokenArtTick] = useState(0);
  useEffect(() => subscribeTokenArt(() => setTokenArtTick(t => t + 1)), []);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [arrows, setArrows] = useState<ArrowLine[]>([]);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const state = ctrl.gameState;

  const toggleFullscreen = async () => {
    if (typeof document === 'undefined') return;
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      ctrl.showToast('Fullscreen was blocked by the browser.');
    }
  };

  const toggleHoverZoom = () => {
    setHoverZoomEnabled(prev => {
      const next = !prev;
      try { localStorage.setItem('mindsculptor_hover_zoom', next ? '1' : '0'); } catch {}
      if (!next) setHoverPreview(null);
      return next;
    });
  };

  const handleCardHover = (card: CardObject | null, clientX?: number) => {
    if (!card || draggingCardRef.current) {
      setHoverPreview(null);
      return;
    }
    if (!hoverZoomEnabled) return;
    const wsRect = workspaceRef.current?.getBoundingClientRect();
    const midX = wsRect ? wsRect.left + wsRect.width * 0.48 : window.innerWidth * 0.45;
    const side: 'left' | 'right' = clientX !== undefined && clientX > midX ? 'left' : 'right';
    setHoverPreview({ card, side });
  };

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Reset dismissed prompt IDs whenever starting/switching games
  useEffect(() => {
    setDismissedPromptIds(new Set());
  }, [ctrl.screen, ctrl.roomId, state?.id]);

  // 1-second live countdown ticker for WS Turn Timers
  useEffect(() => {
    if (!ctrl.turnDeadlineMs) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [ctrl.turnDeadlineMs]);

  const handleLaunchLocal = (opts: {
    format: GameFormat;
    bestOf: MatchBestOf;
    players: Array<{ name: string; isAI?: boolean }>;
  }) => {
    setDismissedMatchKey(null);
    ctrl.startLocalGame(opts);
  };

  // Compute live workspace-wide SVG arrows (Battlefield combat + Docked Stack targets!)
  useLayoutEffect(() => {
    if (!state || !workspaceRef.current) {
      setArrows([]);
      return;
    }
    const ws = workspaceRef.current;
    const rect = ws.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const centerOf = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) return null;
      return { x: (r.left - rect.left) + r.width / 2, y: (r.top - rect.top) + r.height / 2 };
    };
    const mkPath = (p1: { x: number; y: number } | null, p2: { x: number; y: number } | null) => {
      if (!p1 || !p2) return null;
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 6) return null;
      const bend = Math.min(50, dist * 0.18);
      const mx = (p1.x + p2.x) / 2 - (dy / dist) * bend;
      const my = (p1.y + p2.y) / 2 + (dx / dist) * bend;
      return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    };

    const nextArrows: ArrowLine[] = [];
    for (const atk of Object.values(state.combat.attackers)) {
      const src = centerOf(ws.querySelector(`[data-card-id="${atk.attackerId}"]`));
      const tgt = atk.targetKind === 'planeswalker' && atk.targetCardId
        ? centerOf(ws.querySelector(`[data-card-id="${atk.targetCardId}"]`))
        : centerOf(ws.querySelector(`[data-seat-header="${atk.targetSeat}"]`));
      const d = mkPath(src, tgt);
      if (d) nextArrows.push({ key: `atk_${atk.attackerId}`, d, cls: 'arrow-path attack', marker: 'url(#arrowAtk)' });
    }
    for (const blk of Object.values(state.combat.blockers)) {
      const src = centerOf(ws.querySelector(`[data-card-id="${blk.blockerId}"]`));
      const tgt = centerOf(ws.querySelector(`[data-card-id="${blk.attackerId}"]`));
      const d = mkPath(src, tgt);
      if (d) nextArrows.push({ key: `blk_${blk.blockerId}`, d, cls: 'arrow-path block', marker: 'url(#arrowBlk)' });
    }
    for (const st of state.stack) {
      for (const t of st.targets) {
        const src = centerOf(ws.querySelector(`[data-stack-id="${st.id}"]`));
        const tgt = t.kind === 'player'
          ? centerOf(ws.querySelector(`[data-seat-header="${t.seatIdx}"]`))
          : centerOf(ws.querySelector(`[data-card-id="${t.id}"]`));
        const d = mkPath(src, tgt);
        if (d) {
          nextArrows.push({
            key: `st_${st.id}_${t.id || t.seatIdx}`,
            d,
            cls: `arrow-path target ${hoveredStackId === st.id ? 'highlighted' : ''}`,
            marker: 'url(#arrowTgt)'
          });
        }
      }
    }
    setArrows(nextArrows);
  }, [state, railOpen, hoveredStackId, fourPodMode]);

  // Global MTGO keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ctrl.screen !== 'table' || !state) return;
      if (e.key === 'Escape') {
        setCtxMenu(null);
        setModal(null);
        setPendingCast(null);
        setPendingAbility(null);
        setPendingTrigger(null);
        setPendingModalSpell(null);
        setPendingBlockerId(null);
        return;
      }
      if (modal) return;
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (ctrl.mode === 'LOCAL') ctrl.undoLocal(1);
        else ctrl.dispatch({ type: 'REQUEST_ROLLBACK', seatIdx: ctrl.activeControlSeat, targetSeq: Math.max(0, state.seq - 1), reason: 'Undo last step' });
        return;
      }
      const strictBlocked =
        state.rulesMode === 'STRICT' &&
        (state.match.status !== 'IN_GAME' ||
          state.priority.holderSeat !== ctrl.activeControlSeat ||
          state.prompts.some(p => 'seatIdx' in p && p.seatIdx === ctrl.activeControlSeat) ||
          state.triggerQueue.some(tr => tr.controllerSeat === ctrl.activeControlSeat));
      if (e.key === 'F2') {
        e.preventDefault();
        if (!strictBlocked) ctrl.dispatch({ type: 'PASS_PRIORITY', seatIdx: ctrl.activeControlSeat });
      } else if (e.key === 'F6') {
        e.preventDefault();
        ctrl.dispatch({ type: 'TOGGLE_YIELD_TURN', seatIdx: ctrl.activeControlSeat });
      } else if (e.key === ' ' && tag !== 'BUTTON') {
        e.preventDefault();
        if (state.stack.length > 0) {
          if (state.rulesMode === 'STRICT') {
            if (!strictBlocked) ctrl.dispatch({ type: 'PASS_PRIORITY', seatIdx: ctrl.activeControlSeat });
          } else {
            ctrl.dispatch({ type: 'RESOLVE_TOP_STACK', seatIdx: ctrl.activeControlSeat });
          }
        } else if (!strictBlocked) {
          ctrl.dispatch({ type: 'ADVANCE_STEP', seatIdx: ctrl.activeControlSeat });
        }
      } else if (e.key === ']') {
        e.preventDefault();
        setRailOpen(v => !v);
      } else if (e.key.toLowerCase() === 'd' && state.rulesMode !== 'STRICT') {
        ctrl.dispatch({ type: 'DRAW_CARD', seatIdx: ctrl.activeControlSeat, count: 1 });
      } else if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ctrl, state, modal]);

  // Close context menu on outside click
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [ctxMenu]);

  if (ctrl.screen === 'draft' && ctrl.draftState) {
    const dr = ctrl.draftState;
    return (
      <div className="lobby-wrap">
        <div className="lobby-card">
          <div className="lobby-header">
            <div>
              <h1 className="lobby-title">Pod Draft — Pack {dr.packNumber} Pick {dr.pickNumber}</h1>
              <p className="lobby-sub">Status: {dr.status.toUpperCase()} &bull; Pool: {dr.myPool.length} cards drafted</p>
            </div>
            <button type="button" onClick={ctrl.leaveToLobby}>&larr; Leave Draft</button>
          </div>
          {dr.status === 'drafting' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
              {dr.currentPack.map(card => (
                <button
                  key={card.id}
                  type="button"
                  style={{ padding: 8, textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 4 }}
                  onClick={() => ctrl.sendServerMsg({ type: 'DRAFT_PICK', draftId: dr.draftId, cardId: card.id })}
                >
                  <strong>{card.name}</strong>
                  <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{card.manaCost} &bull; {card.typeLine}</span>
                </button>
              ))}
            </div>
          )}
          {dr.status === 'complete' && (
            <div>
              <h3>Tournament Pairings Ready</h3>
              {dr.pairings.map((p, i) => (
                <div key={i} className="badge accent" style={{ marginRight: 8 }}>
                  Round {p.round}: Seat {p.seatA + 1} vs Seat {p.seatB + 1}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (ctrl.screen === 'lobby' || !state) {
    return (
      <>
        {ctrl.toast && <div className="toast">{ctrl.toast}</div>}
        <LobbyView
          onLaunchLocal={handleLaunchLocal}
          wsConnected={ctrl.wsConnected}
          lobbyRooms={ctrl.lobbyRooms}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
          onConnectServer={ctrl.connectServer}
          onSendServerMsg={ctrl.sendServerMsg}
        />
      </>
    );
  }

  const activeSeatObj = state.players[ctrl.activeControlSeat] || state.players[0];
  const handCards = activeSeatObj.zones.hand.map(id => state.cards[id]).filter(Boolean);
  const rules = FORMAT_RULES[state.format];
  const isStrict = state.rulesMode === 'STRICT';
  const isInGame = state.match.status === 'IN_GAME';
  const hasPriority = state.priority.holderSeat === ctrl.activeControlSeat;
  const hasOwnPrompt = state.prompts.some(p => 'seatIdx' in p && p.seatIdx === ctrl.activeControlSeat);
  const hasQueuedTriggers = state.triggerQueue.some(tr => tr.controllerSeat === ctrl.activeControlSeat);
  const canNavigatePrio = !isStrict || (isInGame && hasPriority && !hasOwnPrompt && !hasQueuedTriggers);
  const canAdvanceStep = !isStrict || (canNavigatePrio && state.stack.length === 0);
  const canPassTurn = !isStrict || (canAdvanceStep && state.activeSeat === ctrl.activeControlSeat);
  const isYielded = state.priority.yieldedUntilEotSeats.includes(ctrl.activeControlSeat);
  const hasCombat = Object.keys(state.combat.attackers).length > 0;

  const playableCardIds = new Set(getPlayableHandCardIds(state, ctrl.activeControlSeat));
  const legalAttackerIds = new Set(getLegalAttackerIds(state, ctrl.activeControlSeat));
  const legalBlockerIds = new Set(getLegalBlockerIds(state, ctrl.activeControlSeat));
  const readyUnattacked = Array.from(legalAttackerIds).filter(id => !state.combat.attackers[id]);

  // Valid target sets for glowing amber target rings during cast targeting OR blocker assignment
  const validTargetCardIds = new Set<string>();
  const validTargetPlayerSeats = new Set<number>();
  const validTargetStackIds = new Set<string>();

  if (pendingCast) {
    for (const t of pendingCast.targets) {
      if (t.kind === 'card' && t.id) validTargetCardIds.add(t.id);
      else if (t.kind === 'player' && t.seatIdx !== undefined) validTargetPlayerSeats.add(t.seatIdx);
      else if (t.kind === 'stack' && t.id) validTargetStackIds.add(t.id);
    }
  } else if (pendingAbility) {
    for (const t of pendingAbility.targets) {
      if (t.kind === 'card' && t.id) validTargetCardIds.add(t.id);
      else if (t.kind === 'player' && t.seatIdx !== undefined) validTargetPlayerSeats.add(t.seatIdx);
      else if (t.kind === 'stack' && t.id) validTargetStackIds.add(t.id);
    }
  } else if (pendingTrigger) {
    for (const t of pendingTrigger.targets) {
      if (t.kind === 'card' && t.id) validTargetCardIds.add(t.id);
      else if (t.kind === 'player' && t.seatIdx !== undefined) validTargetPlayerSeats.add(t.seatIdx);
      else if (t.kind === 'stack' && t.id) validTargetStackIds.add(t.id);
    }
  } else if (pendingBlockerId) {
    Object.values(state.combat.attackers)
      .filter(a => a.targetSeat === ctrl.activeControlSeat)
      .forEach(a => validTargetCardIds.add(a.attackerId));
  }

  const handleSelectTarget = (target: TargetRef) => {
    if (pendingCast) {
      ctrl.dispatch({
        type: 'CAST_SPELL',
        seatIdx: ctrl.activeControlSeat,
        cardId: pendingCast.card.id,
        chosenModeIdx: pendingCast.chosenModeIdx,
        targets: [target],
        autoTap: true
      });
      setPendingCast(null);
    } else if (pendingAbility) {
      ctrl.dispatch({
        type: 'ACTIVATE_ABILITY',
        seatIdx: ctrl.activeControlSeat,
        cardId: pendingAbility.card.id,
        abilityIdx: pendingAbility.abilityIdx,
        targets: [target],
        autoTap: true
      });
      setPendingAbility(null);
    } else if (pendingTrigger) {
      ctrl.dispatch({
        type: 'STACK_TRIGGER',
        seatIdx: pendingTrigger.tr.controllerSeat,
        triggerId: pendingTrigger.tr.id,
        targets: [target]
      });
      setPendingTrigger(null);
    } else if (pendingBlockerId && target.kind === 'card' && target.id) {
      ctrl.dispatch({
        type: 'DECLARE_BLOCKER',
        seatIdx: ctrl.activeControlSeat,
        blockerId: pendingBlockerId,
        attackerId: target.id
      });
      setPendingBlockerId(null);
    }
  };

  const handleActivateAbility = (card: CardObject, status: ActivatableAbilityStatus) => {
    setPendingCast(null);
    setPendingAbility(null);
    setPendingModalSpell(null);
    setPendingBlockerId(null);
    if (!status.canActivate) {
      ctrl.showToast(status.reason || 'Cannot activate this ability right now.');
      return;
    }
    const needsTarget = status.ability.kind === 'EQUIP' || Boolean(status.ability.requiresTarget);
    if (needsTarget) {
      if (status.legalTargets.length === 0) {
        ctrl.showToast(`No legal targets for ${status.ability.label || card.name}.`);
        return;
      }
      setPendingAbility({
        card,
        abilityIdx: status.ability.actIdx,
        label: status.ability.label || status.ability.costText,
        targets: status.legalTargets
      });
      return;
    }
    ctrl.dispatch({
      type: 'ACTIVATE_ABILITY',
      seatIdx: ctrl.activeControlSeat,
      cardId: card.id,
      abilityIdx: status.ability.actIdx,
      autoTap: true
    });
  };

  const handlePickModalMode = (card: CardObject, modeIdx: number) => {
    setPendingModalSpell(null);
    const { requiresTarget, targets } = getLegalTargetsForCard(state, ctrl.activeControlSeat, card.id, modeIdx);
    if (requiresTarget) {
      if (targets.length === 0) {
        ctrl.showToast(`No legal targets for chosen mode of ${card.name}.`);
        return;
      }
      setPendingCast({ card, targets, chosenModeIdx: modeIdx });
      return;
    }
    ctrl.dispatch({
      type: 'CAST_SPELL',
      seatIdx: ctrl.activeControlSeat,
      cardId: card.id,
      chosenModeIdx: modeIdx,
      autoTap: true
    });
  };

  const handleHandCardClick = (c: CardObject) => {
    setPendingCast(null);
    setPendingAbility(null);
    setPendingModalSpell(null);
    setPendingBlockerId(null);
    if (/\bland\b/i.test(c.typeLine)) {
      ctrl.dispatch({ type: 'PLAY_LAND', seatIdx: ctrl.activeControlSeat, cardId: c.id });
      return;
    }
    const dsl = compileCardDSL(c);
    if (dsl.modalOptions && dsl.modalOptions.length > 0) {
      setPendingModalSpell({ card: c, options: dsl.modalOptions });
      return;
    }
    const { requiresTarget, targets } = getLegalTargetsForCard(state, ctrl.activeControlSeat, c.id);
    if (requiresTarget) {
      if (targets.length === 0) {
        ctrl.showToast(`No legal targets available for ${c.name}.`);
        return;
      }
      setPendingCast({ card: c, targets });
      return;
    }
    ctrl.dispatch({ type: 'CAST_SPELL', seatIdx: ctrl.activeControlSeat, cardId: c.id, autoTap: true });
  };

  const handleCardDragStart = (e: React.DragEvent, info: DraggedCardInfo) => {
    setCtxMenu(null);
    setHoverPreview(null);
    draggingCardRef.current = info;
    setDraggingCard(info);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('application/x-mind-sculptor-card', JSON.stringify(info));
      e.dataTransfer.setData('text/plain', info.cardId);
    } catch {}
  };

  const handleCardDragEnd = () => {
    draggingCardRef.current = null;
    setDraggingCard(null);
    setDropHoverKey(null);
  };

  const handleDropOnCard = (dragged: DraggedCardInfo, targetCard: CardObject, targetSeat: number) => {
    const info = dragged || draggingCardRef.current;
    draggingCardRef.current = null;
    setDraggingCard(null);
    setDropHoverKey(null);
    if (!info) return;
    const dragCard = state.cards[info.cardId];
    if (!dragCard || dragCard.id === targetCard.id) return;

    // 1. Dragging a spell from Hand directly onto a target permanent!
    if (info.fromZone === 'hand') {
      const dsl = compileCardDSL(dragCard);
      if (dsl.modalOptions && dsl.modalOptions.length > 0) {
        // Check if exactly one modal option legally targets this specific card!
        const matchingModes = dsl.modalOptions.filter(opt => {
          const { targets } = getLegalTargetsForCard(state, ctrl.activeControlSeat, dragCard.id, opt.idx);
          return targets.some(t => t.kind === 'card' && t.id === targetCard.id);
        });
        if (matchingModes.length === 1) {
          ctrl.dispatch({
            type: 'CAST_SPELL',
            seatIdx: ctrl.activeControlSeat,
            cardId: dragCard.id,
            chosenModeIdx: matchingModes[0].idx,
            targets: [{ kind: 'card', id: targetCard.id, seatIdx: targetSeat, label: targetCard.name }],
            autoTap: true
          });
          return;
        }
        setPendingModalSpell({ card: dragCard, options: dsl.modalOptions });
        return;
      }

      const { requiresTarget, targets } = getLegalTargetsForCard(state, ctrl.activeControlSeat, dragCard.id);
      if (requiresTarget && targets.some(t => t.kind === 'card' && t.id === targetCard.id)) {
        ctrl.dispatch({
          type: 'CAST_SPELL',
          seatIdx: ctrl.activeControlSeat,
          cardId: dragCard.id,
          targets: [{ kind: 'card', id: targetCard.id, seatIdx: targetSeat, label: targetCard.name }],
          autoTap: true
        });
        return;
      }
      if (targetSeat === info.seatIdx) {
        handleHandCardClick(dragCard);
      }
      return;
    }

    // 2. Dragging a Battlefield permanent onto another Battlefield permanent!
    if (info.fromZone === 'battlefield') {
      // 2a. Blocking during DECLARE_BLOCKERS
      if (
        state.step === 'DECLARE_BLOCKERS' &&
        legalBlockerIds.has(dragCard.id) &&
        state.combat.attackers[targetCard.id]?.targetSeat === info.seatIdx
      ) {
        ctrl.dispatch({
          type: 'DECLARE_BLOCKER',
          seatIdx: info.seatIdx,
          blockerId: dragCard.id,
          attackerId: targetCard.id
        });
        return;
      }

      // 2b. Equipping Equipment directly onto a creature you control!
      const equipAb = getActivatableAbilities(state, info.seatIdx, dragCard.id).find(
        a => a.ability.kind === 'EQUIP' && a.legalTargets.some(t => t.kind === 'card' && t.id === targetCard.id)
      );
      if (equipAb) {
        if (!equipAb.canActivate) {
          ctrl.showToast(equipAb.reason || `Cannot equip ${dragCard.name} right now.`);
          return;
        }
        ctrl.dispatch({
          type: 'ACTIVATE_ABILITY',
          seatIdx: info.seatIdx,
          cardId: dragCard.id,
          abilityIdx: equipAb.ability.actIdx,
          targets: [{ kind: 'card', id: targetCard.id, seatIdx: targetSeat, label: targetCard.name }],
          autoTap: true
        });
        return;
      }

      // 2c. Attacking an opponent's Planeswalker during DECLARE_ATTACKERS!
      const td = state.derived.byCardId[targetCard.id];
      if (
        state.step === 'DECLARE_ATTACKERS' &&
        legalAttackerIds.has(dragCard.id) &&
        targetSeat !== info.seatIdx &&
        td?.isPlaneswalker
      ) {
        ctrl.dispatch({
          type: 'DECLARE_ATTACKER',
          seatIdx: info.seatIdx,
          cardId: dragCard.id,
          targetKind: 'planeswalker',
          targetSeat,
          targetCardId: targetCard.id
        });
      }
    }
  };

  const handleDropOnPlayer = (dragged: DraggedCardInfo, targetSeat: number) => {
    setDraggingCard(null);
    setDropHoverKey(null);
    const dragCard = state.cards[dragged.cardId];
    const targetPlayer = state.players[targetSeat];
    if (!dragCard || !targetPlayer) return;

    if (dragged.fromZone === 'hand') {
      const { requiresTarget, targets } = getLegalTargetsForCard(state, ctrl.activeControlSeat, dragCard.id);
      if (requiresTarget && targets.some(t => t.kind === 'player' && t.seatIdx === targetSeat)) {
        ctrl.dispatch({
          type: 'CAST_SPELL',
          seatIdx: ctrl.activeControlSeat,
          cardId: dragCard.id,
          targets: [{ kind: 'player', seatIdx: targetSeat, label: targetPlayer.name }],
          autoTap: true
        });
        return;
      }
    } else if (
      dragged.fromZone === 'battlefield' &&
      state.step === 'DECLARE_ATTACKERS' &&
      legalAttackerIds.has(dragCard.id) &&
      targetSeat !== dragged.seatIdx
    ) {
      ctrl.dispatch({
        type: 'DECLARE_ATTACKER',
        seatIdx: dragged.seatIdx,
        cardId: dragCard.id,
        targetKind: 'player',
        targetSeat
      });
    }
  };

  const handleDropOnBattlefield = (dragged: DraggedCardInfo, targetSeat: number) => {
    setDraggingCard(null);
    setDropHoverKey(null);
    const dragCard = state.cards[dragged.cardId];
    if (!dragCard) return;

    if (dragged.fromZone === 'hand') {
      handleHandCardClick(dragCard);
    } else if (
      dragged.fromZone === 'battlefield' &&
      targetSeat !== dragged.seatIdx &&
      state.step === 'DECLARE_ATTACKERS' &&
      legalAttackerIds.has(dragCard.id)
    ) {
      ctrl.dispatch({
        type: 'DECLARE_ATTACKER',
        seatIdx: dragged.seatIdx,
        cardId: dragCard.id,
        targetKind: 'player',
        targetSeat
      });
    }
  };

  const handleDropOnZone = (dragged: DraggedCardInfo, targetSeat: number, zone: ZoneId) => {
    setDraggingCard(null);
    setDropHoverKey(null);
    if (state.rulesMode === 'STRICT') return;
    if (dragged.seatIdx !== targetSeat) return;
    if (dragged.fromZone === zone) return;
    ctrl.dispatch({
      type: 'MOVE_CARD',
      seatIdx: dragged.seatIdx,
      cardId: dragged.cardId,
      toZone: zone,
      position: zone === 'library' ? 'top' : undefined
    });
  };

  const handleDropOnHand = (dragged: DraggedCardInfo) => {
    setDraggingCard(null);
    setDropHoverKey(null);
    if (state.rulesMode === 'STRICT') return;
    if (dragged.fromZone === 'hand') return;
    ctrl.dispatch({
      type: 'MOVE_CARD',
      seatIdx: dragged.seatIdx,
      cardId: dragged.cardId,
      toZone: 'hand'
    });
  };

  const handleDropOnStack = (dragged: DraggedCardInfo) => {
    setDraggingCard(null);
    setDropHoverKey(null);
    const dragCard = state.cards[dragged.cardId];
    if (!dragCard || dragged.fromZone !== 'hand') return;
    handleHandCardClick(dragCard);
  };

  const handleDropOnStackItem = (dragged: DraggedCardInfo, item: StackItem) => {
    setDraggingCard(null);
    setDropHoverKey(null);
    const dragCard = state.cards[dragged.cardId];
    if (!dragCard || dragged.fromZone !== 'hand') return;
    const { requiresTarget, targets } = getLegalTargetsForCard(state, ctrl.activeControlSeat, dragCard.id);
    if (requiresTarget && targets.some(t => t.kind === 'stack' && t.id === item.id)) {
      ctrl.dispatch({
        type: 'CAST_SPELL',
        seatIdx: ctrl.activeControlSeat,
        cardId: dragCard.id,
        targets: [{ kind: 'stack', id: item.id, seatIdx: item.controllerSeat, label: item.name }],
        autoTap: true
      });
      return;
    }
    handleHandCardClick(dragCard);
  };

  // Active interactive Scry/Surveil, Library Tutor, or Mulligan prompt for the current player
  const activeMulliganPrompt = state.prompts.find(
    (p): p is Extract<typeof state.prompts[number], { kind: 'MULLIGAN_DECISION' }> =>
      p.kind === 'MULLIGAN_DECISION' && p.seatIdx === ctrl.activeControlSeat && !dismissedPromptIds.has(p.id)
  );
  const activeHandChoicePrompt = state.prompts.find(
    (p): p is Extract<typeof state.prompts[number], { kind: 'HAND_CHOICE' }> =>
      p.kind === 'HAND_CHOICE' && p.seatIdx === ctrl.activeControlSeat && !dismissedPromptIds.has(p.id)
  );
  const activeScryPrompt = state.prompts.find(
    (p): p is Extract<typeof state.prompts[number], { kind: 'SCRY_SURVEIL' }> =>
      p.kind === 'SCRY_SURVEIL' && p.seatIdx === ctrl.activeControlSeat && !dismissedPromptIds.has(p.id)
  );
  const activeTutorPrompt = state.prompts.find(
    (p): p is Extract<typeof state.prompts[number], { kind: 'TUTOR_LIBRARY' }> =>
      p.kind === 'TUTOR_LIBRARY' && p.seatIdx === ctrl.activeControlSeat && !dismissedPromptIds.has(p.id)
  );
  const activeChoicePrompt = state.prompts.find(
    (p): p is Extract<typeof state.prompts[number], { kind: 'MAY_TRIGGER' | 'COMMANDER_ZONE_CHOICE' | 'SHOCKLAND_CHOICE' | 'READ_AHEAD_CHOICE' | 'CHOOSE_MANA_COLOR' | 'WARD_PAYMENT' | 'PAY_OR_SACRIFICE' | 'PAY_ENERGY_CHOICE' | 'BOUNCE_OWN_CHOICE' | 'CHOOSE_TARGET_DAMAGE' | 'KEEP_PER_TYPE_CHOICE' }> =>
      (p.kind === 'MAY_TRIGGER' || p.kind === 'COMMANDER_ZONE_CHOICE' || p.kind === 'SHOCKLAND_CHOICE' || p.kind === 'READ_AHEAD_CHOICE' || p.kind === 'CHOOSE_MANA_COLOR' || p.kind === 'WARD_PAYMENT' || p.kind === 'PAY_OR_SACRIFICE' || p.kind === 'PAY_ENERGY_CHOICE' || p.kind === 'BOUNCE_OWN_CHOICE' || p.kind === 'CHOOSE_TARGET_DAMAGE' || p.kind === 'KEEP_PER_TYPE_CHOICE') &&
      p.seatIdx === ctrl.activeControlSeat &&
      !dismissedPromptIds.has(p.id)
  );

  // Live formatted turn timer countdown
  const remainingSec = ctrl.turnDeadlineMs ? Math.max(0, Math.ceil((ctrl.turnDeadlineMs - nowMs) / 1000)) : null;
  const timerLabel =
    remainingSec !== null
      ? `${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, '0')}`
      : null;

  const handleBattlefieldCardClick = (card: CardObject, sIdx: number, e?: React.MouseEvent) => {
    // 1. Direct left-click attacking during DECLARE_ATTACKERS!
    if (state.step === 'DECLARE_ATTACKERS' && sIdx === ctrl.activeControlSeat && legalAttackerIds.has(card.id)) {
      if (state.combat.attackers[card.id]) {
        ctrl.dispatch({ type: 'REMOVE_ATTACKER', seatIdx: sIdx, cardId: card.id });
      } else {
        const targetSeat = state.players.find(p => p.seatIdx !== sIdx && !p.lost)?.seatIdx ?? 0;
        ctrl.dispatch({ type: 'DECLARE_ATTACKER', seatIdx: sIdx, cardId: card.id, targetKind: 'player', targetSeat });
      }
      return;
    }

    // 2. Direct left-click blocking during DECLARE_BLOCKERS!
    if (state.step === 'DECLARE_BLOCKERS' && sIdx === ctrl.activeControlSeat && legalBlockerIds.has(card.id)) {
      if (state.combat.blockers[card.id]) {
        ctrl.dispatch({ type: 'REMOVE_BLOCKER', seatIdx: sIdx, blockerId: card.id });
        return;
      }
      const incoming = Object.values(state.combat.attackers).filter(a => a.targetSeat === sIdx);
      if (incoming.length === 1) {
        ctrl.dispatch({ type: 'DECLARE_BLOCKER', seatIdx: sIdx, blockerId: card.id, attackerId: incoming[0].attackerId });
      } else if (incoming.length > 1) {
        setPendingBlockerId(card.id);
      }
      return;
    }

    // 3. Own Planeswalker: pin in Card Inspector & open ability menu directly (never tap a Planeswalker on click!)
    const liveDerived = state.derived.byCardId[card.id];
    const activeType = liveDerived?.typeLine || card.faces?.[card.activeFaceIndex || 0]?.typeLine || card.typeLine;
    const isPw = liveDerived ? liveDerived.isPlaneswalker : /\bplaneswalker\b/i.test(activeType);
    if (isPw) {
      setInspectedCard(card);
      if (sIdx === ctrl.activeControlSeat && e) {
        e.stopPropagation();
        openCtxAt(e, { kind: 'card', card, seatIdx: sIdx });
      }
      return;
    }

    // 4. Default: Tap for mana (lands/rocks) or toggle tap (own permanents only in STRICT mode!)
    if (state.rulesMode === 'STRICT' && sIdx !== ctrl.activeControlSeat) {
      setInspectedCard(card);
      return;
    }
    const dsl = compileCardDSL(card);
    const hasManaAbility =
      (liveDerived ? liveDerived.isLand : /\bland\b/i.test(activeType)) ||
      dsl.activatedAbilities.some(a => a.isManaAbility && !a.sacSelf);
    const sacManaAb = !hasManaAbility
      ? dsl.activatedAbilities.find(a => a.kind === 'SAC_MANA' && (!a.tapCost || !card.tapped))
      : undefined;
    if (hasManaAbility && !card.tapped) {
      ctrl.dispatch({ type: 'ACTIVATE_MANA_ABILITY', seatIdx: sIdx, cardId: card.id });
    } else if (sacManaAb) {
      ctrl.dispatch({ type: 'ACTIVATE_ABILITY', seatIdx: sIdx, cardId: card.id, abilityIdx: sacManaAb.actIdx });
    } else {
      ctrl.dispatch({ type: 'TAP_CARD', seatIdx: sIdx, cardId: card.id });
    }
  };

  const openZoneModal = (targetSeat: number, tab: ZoneId) => {
    if (!ctrl.isSpectator) {
      ctrl.dispatch({ type: 'INSPECT_ZONE', seatIdx: ctrl.activeControlSeat, targetSeat, zone: tab });
    }
    setModal({ kind: 'zones', seatIdx: targetSeat, tab });
  };

  return (
    <div
      className="app-shell"
      onContextMenu={e => {
        const tag = ((e.target as HTMLElement | null)?.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        openCtxAt(e, { kind: 'table', seatIdx: ctrl.activeControlSeat });
      }}
    >
      {ctrl.toast && <div className="toast">{ctrl.toast}</div>}

      {/* Slim MTGO Topbar */}
      <header className="topbar">
        <div className="topbar-group">
          <span className="badge accent">{ctrl.mode === 'WS' ? `LIVE ${ctrl.roomId}` : 'LOCAL ENGINE'}</span>
          <span className="badge">{rules.label}</span>
          {ctrl.mode === 'LOCAL' ? (
            <button
              type="button"
              className={state.rulesMode === 'STRICT' ? 'active-pill' : 'warn'}
              title={
                state.rulesMode === 'STRICT'
                  ? 'Strict MTG Rules Enforcement ON (priority, timing, land drops, Menace, Stack) — Click to switch to Sandbox mode'
                  : 'Sandbox Rules Mode (relaxed timing/overrides) — Click to enable Strict MTG Rules'
              }
              onClick={() =>
                ctrl.dispatch({
                  type: 'SET_RULES_MODE',
                  seatIdx: ctrl.activeControlSeat,
                  mode: state.rulesMode === 'STRICT' ? 'SANDBOX' : 'STRICT'
                })
              }
            >
              {state.rulesMode === 'STRICT' ? '⚖️ Strict' : '🧪 Sandbox'}
            </button>
          ) : (
            <span className={`badge ${state.rulesMode === 'STRICT' ? 'live' : 'warn'}`}>
              {state.rulesMode === 'STRICT' ? '⚖️ Strict' : '🧪 Sandbox'}
            </span>
          )}
          <span className="badge live">Turn {state.turnNumber} &bull; {STEP_SHORT[state.step]}</span>
          {(() => {
            const m = state.match;
            const scoreStr = state.players.map(p => m.wins[p.seatIdx] || 0).join('-');
            const drawStr = m.draws > 0 ? ` (${m.draws}D)` : '';
            const label = m.bestOf > 1
              ? `🏆 G${m.gameNumber} Bo${m.bestOf} · ${scoreStr}${drawStr}`
              : '🏆 Match';
            return (
              <button
                type="button"
                className={m.status !== 'IN_GAME' ? 'warn' : ''}
                title="Open Match Scoreboard, Concede & Draw Options"
                onClick={() => setModal({ kind: 'match' })}
              >
                {label}
              </button>
            );
          })()}
          {timerLabel !== null && (
            <span className={`badge ${remainingSec !== null && remainingSec <= 20 ? 'warn' : 'accent'}`} title="Active Turn Timer">
              ⏱ {timerLabel}
            </span>
          )}
          {ctrl.isSpectator && (
            <span className="badge warn">👁️ Spectating</span>
          )}
          {state.match.status === 'COMPLETE' && (
            <span className="badge warn">
              {state.match.matchIsDraw
                ? '🤝 Match Draw'
                : `🏆 Match Winner: ${state.players[state.match.matchWinnerSeat ?? 0]?.name}`}
            </span>
          )}
          {state.match.status === 'BETWEEN_GAMES' && (
            <span className="badge accent">
              {state.gameIsDraw
                ? `🤝 G${state.match.gameNumber} Draw`
                : `🏆 G${state.match.gameNumber}: ${state.players[state.winnerSeat ?? 0]?.name}`}
            </span>
          )}
        </div>

        <div className="topbar-group">
          {ctrl.mode === 'WS' && (
            <button type="button" className="primary" onClick={ctrl.copyInviteLink} title="Copy shareable room link (?room=...)">
              🔗 Copy Invite
            </button>
          )}
          {ctrl.isSpectator && ctrl.openSeats > 0 && (
            <button type="button" className="success" onClick={ctrl.claimOpenSeat}>
              🪑 Claim Seat ({ctrl.openSeats})
            </button>
          )}
          {state.players.length > 2 && (
            <button type="button" onClick={() => setFourPodMode(m => m === 'focus' ? 'grid' : 'focus')}>
              {fourPodMode === 'focus' ? '◫ Primary Focus' : '⊞ 2×2 Grid'}
            </button>
          )}
          <button
            type="button"
            className={hoverZoomEnabled ? 'active-pill' : ''}
            onClick={toggleHoverZoom}
            title={hoverZoomEnabled ? 'Disable floating magnified card preview' : 'Enable floating magnified card preview'}
          >
            🔍
          </button>
          <button
            type="button"
            className={isFullscreen ? 'active-pill' : ''}
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit Fullscreen (F)' : 'Enter Fullscreen (F)'}
          >
            {isFullscreen ? '🗗' : '⛶'}
          </button>
          <button
            type="button"
            onClick={() => {
              const next = toggleSound();
              setSoundOn(next);
            }}
            title={soundOn ? 'Mute sound cues' : 'Enable sound cues'}
          >
            {soundOn ? '🔊' : '🔇'}
          </button>
          <button
            type="button"
            onClick={() => {
              if (ctrl.mode === 'LOCAL') ctrl.undoLocal(1);
              else ctrl.dispatch({ type: 'REQUEST_ROLLBACK', seatIdx: ctrl.activeControlSeat, targetSeq: Math.max(0, state.seq - 1), reason: 'Undo last action' });
            }}
          >
            ↩ {ctrl.mode === 'LOCAL' ? 'Undo' : 'Request Rollback'}
          </button>
          <button type="button" onClick={() => setModal({ kind: 'deck' })}>📚 Deckbuilder</button>
          {!isStrict && (
            <button type="button" onClick={() => setModal({ kind: 'sandbox' })}>🧪 Sandbox</button>
          )}
          <button type="button" onClick={() => setModal({ kind: 'bug', card: inspectedCard || undefined })}>🐛 Report Bug</button>
          <button type="button" className={railOpen ? 'active-pill' : ''} onClick={() => setRailOpen(v => !v)}>
            ◫ Rail
          </button>
          <button type="button" className="danger" onClick={ctrl.leaveToLobby}>Leave</button>
        </div>
      </header>

      {/* Main 2-Column Zero-Overlap Workspace */}
      <div ref={workspaceRef} className={`workspace ${railOpen ? '' : 'rail-collapsed'}`}>
        <div className="main-col">
          {state.match.drawOffer && (() => {
            const offer = state.match.drawOffer!;
            const fromName = state.players[offer.fromSeat]?.name || `Seat ${offer.fromSeat + 1}`;
            const alreadyAccepted = offer.acceptedSeats.includes(ctrl.activeControlSeat);
            const responderSeat = !alreadyAccepted
              ? ctrl.activeControlSeat
              : (ctrl.mode === 'LOCAL'
                  ? state.players.find(p => !p.isAI && !offer.acceptedSeats.includes(p.seatIdx))?.seatIdx ?? null
                  : null);
            return (
              <div className="action-mode-banner" style={{ background: 'rgba(120, 53, 15, 0.92)' }}>
                <span>
                  🤝 {fromName} offered an intentional {offer.scope} draw.
                  {responderSeat === null ? ' Waiting for opponent response...' : ''}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {responderSeat !== null && (
                    <>
                      <button
                        type="button"
                        className="success"
                        onClick={() => ctrl.dispatch({ type: 'RESPOND_DRAW', seatIdx: responderSeat, accept: true })}
                      >
                        ✅ Accept Draw
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => ctrl.dispatch({ type: 'RESPOND_DRAW', seatIdx: responderSeat, accept: false })}
                      >
                        ✕ Decline
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })()}

          {state.match.status === 'PRE_GAME' && (() => {
            const seatStatus = state.players.map(p => ({
              seatIdx: p.seatIdx,
              name: p.name,
              isAI: p.isAI,
              count: p.zones.library.length + p.zones.command.length + p.zones.hand.length
            }));
            const humanMissing = seatStatus.filter(s => !s.isAI && s.count === 0);
            const aiMissing = seatStatus.filter(s => s.isAI && s.count === 0);
            const allHumansLoaded = humanMissing.length === 0;
            const canClickStart =
              !startingMatch &&
              (ctrl.mode === 'LOCAL' ? allHumansLoaded : seatStatus.every(s => s.count > 0));

            const handleStartMatchClick = async () => {
              if (!canClickStart) return;
              setStartingMatch(true);
              try {
                // In local Play vs AI, automatically load a random legal meta deck for any AI seat without a deck!
                if (ctrl.mode === 'LOCAL' && aiMissing.length > 0) {
                  const pool = getMetaDecksForFormat(state.format);
                  const hasCmd = FORMAT_RULES[state.format].hasCommander;
                  for (const ai of aiMissing) {
                    const pick = pool[Math.floor(Math.random() * pool.length)];
                    if (pick) {
                      const parsed = parseDecklistText(pick.decklist, hasCmd);
                      const { cards } = await fetchScryfallDeck(parsed);
                      ctrl.dispatch({ type: 'LOAD_DECK', seatIdx: ai.seatIdx, cards, shuffle: true, startOpeningHand: false });
                    }
                  }
                }
                ctrl.dispatch({ type: 'START_MATCH', seatIdx: ctrl.activeControlSeat });
              } finally {
                setStartingMatch(false);
              }
            };

            return (
              <div className="action-mode-banner" style={{ background: 'rgba(15, 23, 42, 0.95)', borderColor: '#38bdf8', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong>🎴 Pre-Game Setup:</strong>
                  {seatStatus.map(s => (
                    <span key={s.seatIdx} className={`badge ${s.count > 0 ? 'live' : 'warn'}`}>
                      {s.name}: {s.count > 0 ? `✓ ${s.count} cards` : s.isAI ? '🤖 Auto-Deck Ready' : '⏳ Load Deck'}
                    </span>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" onClick={() => setModal({ kind: 'deck' })}>
                    📚 Load Deck
                  </button>
                  <button
                    type="button"
                    className="success"
                    disabled={!canClickStart}
                    title={
                      canClickStart
                        ? 'Randomly select who goes first and deal opening hands to all players'
                        : 'All human players must load a deck first'
                    }
                    onClick={handleStartMatchClick}
                  >
                    {startingMatch
                      ? '⏳ Loading AI Deck...'
                      : state.players.length > 1
                        ? '🎲 Start Match (Random First Player)'
                        : '🎲 Start Fishbowl'}
                  </button>
                </div>
              </div>
            );
          })()}

          {(state.match.status === 'BETWEEN_GAMES' || state.match.status === 'COMPLETE') && !modal && (
            <div className="action-mode-banner" style={{ background: 'rgba(30, 58, 138, 0.92)' }}>
              <span>
                {state.match.status === 'COMPLETE'
                  ? state.match.matchIsDraw
                    ? '🤝 Match ended in a draw.'
                    : `🏆 ${state.players[state.match.matchWinnerSeat ?? 0]?.name || 'Player'} won the match!`
                  : `Game ${state.match.gameNumber} finished — ${state.players[state.match.playDrawChooserSeat ?? 0]?.name || 'Chooser'} chooses Play or Draw for Game ${state.match.gameNumber + 1}.`}
              </span>
              <button type="button" className="primary" onClick={() => setModal({ kind: 'match' })}>
                Open Match Summary
              </button>
            </div>
          )}

          {(pendingCast || pendingAbility || pendingTrigger || pendingBlockerId) && (
            <div className="action-mode-banner">
              <span>
                {pendingCast
                  ? `🎯 Choose a glowing target for ${pendingCast.card.name} (Esc to cancel)`
                  : pendingAbility
                  ? `🎯 Choose a glowing target for ${pendingAbility.card.name}: ${pendingAbility.label} (Esc to cancel)`
                  : pendingTrigger
                  ? `🎯 Choose a glowing target for ${pendingTrigger.tr.sourceName} trigger (Esc to cancel)`
                  : `🛡️ Choose which glowing attacker ${state.cards[pendingBlockerId!]?.name || 'blocker'} blocks (Esc to cancel)`}
              </span>
              <button type="button" onClick={() => { setPendingCast(null); setPendingAbility(null); setPendingTrigger(null); setPendingBlockerId(null); }}>
                Cancel
              </button>
            </div>
          )}

          <Battlefield
            state={state}
            primarySeat={ctrl.activeControlSeat}
            fourPodMode={fourPodMode}
            legalAttackerIds={legalAttackerIds}
            legalBlockerIds={legalBlockerIds}
            validTargetCardIds={validTargetCardIds}
            validTargetPlayerSeats={validTargetPlayerSeats}
            draggingCard={draggingCard}
            dropHoverKey={dropHoverKey}
            onCardDragStart={handleCardDragStart}
            onCardDragEnd={handleCardDragEnd}
            onDropHover={setDropHoverKey}
            onDropOnCard={handleDropOnCard}
            onDropOnPlayer={handleDropOnPlayer}
            onDropOnBattlefield={handleDropOnBattlefield}
            onDropOnZone={handleDropOnZone}
            onSelectTarget={handleSelectTarget}
            onInspect={setInspectedCard}
            onCardHover={handleCardHover}
            onCardClick={handleBattlefieldCardClick}
            onCardContext={(e, card, seatIdx) => {
              openCtxAt(e, { kind: 'card', card, seatIdx });
            }}
            onZoneContext={(e, seatIdx, zone) => {
              openCtxAt(e, { kind: 'zone', seatIdx, zone });
            }}
            onPlayerContext={(e, seatIdx) => {
              openCtxAt(e, { kind: 'player', seatIdx });
            }}
            onTableContext={(e, seatIdx) => {
              openCtxAt(e, { kind: 'table', seatIdx });
            }}
            onOpenZones={(seatIdx, tab) => openZoneModal(seatIdx, tab)}
            onDispatch={ctrl.dispatch}
          />

          {/* Single-Line 13-Step MTGO Phase & Priority Strip */}
          <div className="phase-bar">
            <div className="topbar-group">
              <span className="badge live">T{state.turnNumber} · S{state.activeSeat + 1}</span>
              <span className="badge accent">Prio: S{state.priority.holderSeat + 1}</span>
            </div>

            <div className="phase-steps">
              {TURN_STEPS.map(st => {
                const stop = state.priority.stops[ctrl.activeControlSeat]?.[st];
                const hasStop = Boolean(stop?.ownTurn || stop?.oppTurn);
                const isCombat = ['BEGIN_COMBAT', 'DECLARE_ATTACKERS', 'DECLARE_BLOCKERS', 'FIRST_STRIKE_DAMAGE', 'COMBAT_DAMAGE', 'END_COMBAT'].includes(st);
                return (
                  <button
                    key={st}
                    type="button"
                    className={`phase-btn ${state.step === st ? 'is-current' : ''} ${isCombat ? 'is-combat' : ''}`}
                    title={
                      isStrict
                        ? `${st} (Click to toggle stop on your turn · Right-click for stop options)`
                        : `${st} (Click to advance step · Right-click to toggle priority stop)`
                    }
                    onContextMenu={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      openCtxAt(e, { kind: 'step', step: st });
                    }}
                    onClick={() => {
                      if (isStrict) {
                        ctrl.dispatch({
                          type: 'SET_STEP_STOP',
                          seatIdx: ctrl.activeControlSeat,
                          step: st,
                          ownTurn: !Boolean(stop?.ownTurn),
                          oppTurn: Boolean(stop?.oppTurn)
                        });
                      } else {
                        ctrl.dispatch({ type: 'ADVANCE_STEP', seatIdx: ctrl.activeControlSeat });
                      }
                    }}
                  >
                    {STEP_SHORT[st]}
                    <span className={`stop-dot ${hasStop ? 'on' : ''}`} />
                  </button>
                );
              })}
            </div>

            <div className="topbar-group">
              {readyUnattacked.length > 0 && (
                <button
                  type="button"
                  className="warn"
                  onClick={() => {
                    const targetSeat = state.players.find(p => p.seatIdx !== ctrl.activeControlSeat && !p.lost)?.seatIdx ?? 0;
                    readyUnattacked.forEach(cid => {
                      ctrl.dispatch({ type: 'DECLARE_ATTACKER', seatIdx: ctrl.activeControlSeat, cardId: cid, targetKind: 'player', targetSeat });
                    });
                  }}
                >
                  ⚔️ Attack All ({readyUnattacked.length})
                </button>
              )}
              {hasCombat && !state.combat.regularDamageDealt && state.rulesMode !== 'STRICT' && (
                <button type="button" className="danger" onClick={() => ctrl.dispatch({ type: 'RESOLVE_COMBAT_DAMAGE', seatIdx: ctrl.activeControlSeat })}>
                  💥 Damage
                </button>
              )}
              <button
                type="button"
                className="active-pill"
                disabled={!canNavigatePrio}
                title={canNavigatePrio ? 'Pass priority (F2)' : 'Waiting for opponent priority or active prompt'}
                onClick={() => ctrl.dispatch({ type: 'PASS_PRIORITY', seatIdx: ctrl.activeControlSeat })}
              >
                OK (F2)
              </button>
              <button
                type="button"
                className={state.priority.holdPrioritySeats.includes(ctrl.activeControlSeat) ? 'warn' : ''}
                title="Hold Priority: retain priority after casting spells or activating abilities so you can respond to your own stack items (CR 117.3c)"
                onClick={() => ctrl.dispatch({ type: 'TOGGLE_HOLD_PRIORITY', seatIdx: ctrl.activeControlSeat })}
              >
                {state.priority.holdPrioritySeats.includes(ctrl.activeControlSeat) ? '✋ Holding' : '✋ Hold Prio'}
              </button>
              <button
                type="button"
                className={isYielded ? 'warn' : ''}
                onClick={() => ctrl.dispatch({ type: 'TOGGLE_YIELD_TURN', seatIdx: ctrl.activeControlSeat })}
              >
                {isYielded ? 'F6 ✓' : 'F6'}
              </button>
              <button
                type="button"
                className="primary"
                disabled={!canAdvanceStep}
                title={canAdvanceStep ? 'Advance to next step' : 'Cannot advance step while stack is non-empty or without priority'}
                onClick={() => ctrl.dispatch({ type: 'ADVANCE_STEP', seatIdx: ctrl.activeControlSeat })}
              >
                Step &rarr;
              </button>
              <button
                type="button"
                className="success"
                disabled={!canPassTurn}
                title={canPassTurn ? 'Pass turn to next player' : 'Can only pass turn on your turn with priority and an empty stack'}
                onClick={() => ctrl.dispatch({ type: 'PASS_TURN', seatIdx: ctrl.activeControlSeat })}
              >
                Pass &rarr;
              </button>
            </div>
          </div>

          {/* Bottom Hand & Floating Mana Dock */}
          <section className="hand-dock">
            <div className="hand-bar">
              <div className="topbar-group">
                <strong style={{ fontSize: 12 }}>{activeSeatObj.name} Hand ({handCards.length})</strong>
                {ctrl.mode === 'LOCAL' && state.rulesMode === 'SANDBOX' && state.players.length > 1 && state.players.map(p => (
                  <button
                    key={p.seatIdx}
                    type="button"
                    className={ctrl.activeControlSeat === p.seatIdx ? 'active-pill' : ''}
                    onClick={() => ctrl.setActiveControlSeat(p.seatIdx)}
                  >
                    S{p.seatIdx + 1}
                  </button>
                ))}
                {!isStrict && (
                  <>
                    <button type="button" className="primary" onClick={() => ctrl.dispatch({ type: 'DRAW_CARD', seatIdx: ctrl.activeControlSeat, count: 1 })}>
                      Draw (D)
                    </button>
                    <button
                      type="button"
                      onClick={() => setModal({ kind: 'token' })}
                      title="Search any official Scryfall token or create custom tokens (unlimited quantity)"
                    >
                      + Token
                    </button>
                  </>
                )}
              </div>
              <div className="topbar-group">
                <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>Click or drag cards to play, target, equip, attack, or move zones</span>
              </div>
            </div>

            <div className="hand-main">
              <div
                className={`hand-cards ${draggingCard && draggingCard.fromZone !== 'hand' ? 'is-drop-ready' : ''} ${dropHoverKey === 'hand' ? 'is-drop-over' : ''}`}
                onDragOver={e => {
                  if (!draggingCard || draggingCard.fromZone === 'hand') return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dropHoverKey !== 'hand') setDropHoverKey('hand');
                }}
                onDragLeave={e => {
                  if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  if (dropHoverKey === 'hand') setDropHoverKey(null);
                }}
                onDrop={e => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDropHoverKey(null);
                  let payload = draggingCard;
                  if (!payload) {
                    try {
                      const raw = e.dataTransfer.getData('application/x-mind-sculptor-card');
                      if (raw) payload = JSON.parse(raw) as DraggedCardInfo;
                    } catch {}
                  }
                  if (payload) handleDropOnHand(payload);
                }}
              >
                {handCards.map(c => {
                  const isPlayable = playableCardIds.has(c.id);
                  return (
                    <div
                      key={c.id}
                      draggable
                      className={`card-tile ${isPlayable ? 'is-playable' : ''} ${draggingCard?.cardId === c.id ? 'is-dragging' : ''}`}
                      style={{ height: 118 }}
                      onDragStart={e => handleCardDragStart(e, { cardId: c.id, seatIdx: ctrl.activeControlSeat, fromZone: 'hand' })}
                      onDragEnd={handleCardDragEnd}
                      onMouseEnter={e => {
                        setInspectedCard(c);
                        handleCardHover(c, e.clientX);
                      }}
                      onMouseLeave={() => handleCardHover(null)}
                      onClick={() => handleHandCardClick(c)}
                      onContextMenu={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        openCtxAt(e, { kind: 'card', card: c, seatIdx: ctrl.activeControlSeat });
                      }}
                    >
                      {(() => {
                        const handImg = getDisplayCardImg(c);
                        return handImg ? (
                          <img src={handImg} alt={c.name} draggable={false} />
                        ) : (
                          <div className="card-fallback">
                            <strong>{c.name}</strong>
                            <span style={{ color: 'var(--muted)' }}>{c.manaCost}</span>
                          </div>
                        );
                      })()}
                    </div>
                  );
                })}
              </div>

              <aside className="mana-panel">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5 }}>
                  <strong style={{ letterSpacing: '0.03em', textTransform: 'uppercase', color: '#cbd5e1' }}>Floating Mana</strong>
                  <button
                    type="button"
                    className="mana-clear-btn"
                    onClick={() => ctrl.dispatch({ type: 'EMPTY_MANA_POOL', seatIdx: ctrl.activeControlSeat })}
                  >
                    Clear Pool
                  </button>
                </div>
                <div className="mana-grid">
                  {MANA_META.map(m => {
                    const count = activeSeatObj.manaPool[m.key];
                    return (
                      <div
                        key={m.key}
                        className={`mana-chip mana-${m.cls} ${count > 0 ? 'has-mana' : ''}`}
                        title={`${m.label} Mana (Right-click for quick actions)`}
                        onContextMenu={e => {
                          e.preventDefault();
                          e.stopPropagation();
                          openCtxAt(e, { kind: 'mana', manaType: m.key, label: m.label });
                        }}
                      >
                        <button
                          type="button"
                          className="mana-adj-btn"
                          aria-label={`Subtract ${m.label} mana`}
                          onClick={() => ctrl.dispatch({ type: 'ADD_MANA', seatIdx: ctrl.activeControlSeat, manaType: m.key, amount: -1 })}
                        >
                          &minus;
                        </button>
                        <button
                          type="button"
                          className="mana-symbol-btn"
                          aria-label={`Add ${m.label} mana`}
                          onClick={() => ctrl.dispatch({ type: 'ADD_MANA', seatIdx: ctrl.activeControlSeat, manaType: m.key, amount: 1 })}
                        >
                          <span className={`mana-pip mana-pip-${m.cls}`} aria-hidden="true">{m.svg}</span>
                          <span className="mana-count">{count}</span>
                        </button>
                        <button
                          type="button"
                          className="mana-adj-btn"
                          aria-label={`Add ${m.label} mana`}
                          onClick={() => ctrl.dispatch({ type: 'ADD_MANA', seatIdx: ctrl.activeControlSeat, manaType: m.key, amount: 1 })}
                        >
                          +
                        </button>
                      </div>
                    );
                  })}
                </div>
                {(activeSeatObj.restrictedMana?.length ?? 0) > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 4,
                      marginTop: 4,
                      fontSize: 10.5
                    }}
                  >
                    {Array.from(
                      (activeSeatObj.restrictedMana || []).reduce((acc, u) => {
                        const k = `${u.type}::${u.restriction.label}`;
                        const existing = acc.get(k);
                        if (existing) existing.count += 1;
                        else acc.set(k, { type: u.type, label: u.restriction.label, source: u.sourceName, count: 1 });
                        return acc;
                      }, new Map<string, { type: string; label: string; source: string; count: number }>()).values()
                    ).map(item => (
                      <span
                        key={`${item.type}::${item.label}`}
                        title={`CR 106.6 Restricted Mana from ${item.source}: ${item.label}`}
                        style={{
                          padding: '2px 6px',
                          borderRadius: 6,
                          background: 'rgba(245, 158, 11, 0.16)',
                          border: '1px solid rgba(245, 158, 11, 0.45)',
                          color: '#fde68a',
                          fontWeight: 600
                        }}
                      >
                        🔒 {`{${item.type}}`}×{item.count} &middot; {item.label}
                      </span>
                    ))}
                  </div>
                )}
              </aside>
            </div>
          </section>
          {/* Floating Non-Blocking Magnified Card Preview Overlay */}
          {!draggingCard && hoverPreview && (hoverZoomEnabled || hoverPreview.force) && (() => {
            const live = state.cards[hoverPreview.card.id] || hoverPreview.card;
            const d = state.derived.byCardId[live.id];
            const activeFace = live.faces?.[live.activeFaceIndex || 0];
            const dispName = d?.name || activeFace?.name || live.name;
            const dispType = d?.typeLine || activeFace?.typeLine || live.typeLine;
            const dispMana = activeFace ? activeFace.manaCost : live.manaCost;
            const dispOracle = activeFace ? activeFace.oracleText : live.oracleText;
            const kws = d?.keywords || live.keywords;
            const liveImg = getDisplayCardImg(live);
            return (
              <div className={`card-magnifier side-${hoverPreview.side}`} aria-hidden="true">
                {liveImg ? (
                  <img className="card-magnifier-img" src={liveImg} alt={dispName} />
                ) : (
                  <div className="card-magnifier-fallback">
                    <div className="card-magnifier-head">
                      <strong>{dispName}</strong>
                      <span>{dispMana}</span>
                    </div>
                    <div className="card-magnifier-type">{dispType}</div>
                    {dispOracle && <div className="card-magnifier-oracle">{dispOracle}</div>}
                    {d?.hasPT && <div className="card-magnifier-pt">{d.power}/{d.toughness}</div>}
                  </div>
                )}
                {(d?.hasPT || (d?.isPlaneswalker && d.loyalty > 0) || kws.length > 0 || (d && d.appliedEffects.length > 0)) && (
                  <div className="card-magnifier-footer">
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontWeight: 800 }}>
                      <span>{dispName}</span>
                      {d?.hasPT && (
                        <span style={{ color: '#38bdf8' }}>
                          {d.power}/{d.toughness}{d.damage > 0 ? ` (-${d.damage})` : ''}
                        </span>
                      )}
                      {d?.isPlaneswalker && (
                        <span style={{ color: '#fbbf24' }}>Loyalty {d.loyalty}</span>
                      )}
                    </div>
                    {kws.length > 0 && (
                      <div style={{ color: '#7dd3fc', fontSize: 10.5 }}>{kws.join(' • ')}</div>
                    )}
                    {d && d.appliedEffects.length > 0 && (
                      <div style={{ color: '#fde68a', fontSize: 10 }}>
                        CR 613: {d.appliedEffects.join(' • ')}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {railOpen && (
          <RightRail
            state={state}
            activeControlSeat={ctrl.activeControlSeat}
            inspectedCard={inspectedCard}
            hoveredStackId={hoveredStackId}
            validTargetStackIds={validTargetStackIds}
            draggingCard={draggingCard}
            dropHoverKey={dropHoverKey}
            onDropHover={setDropHoverKey}
            onDropOnStack={handleDropOnStack}
            onDropOnStackItem={handleDropOnStackItem}
            hoverZoomEnabled={hoverZoomEnabled}
            onToggleHoverZoom={toggleHoverZoom}
            onMagnifyInspectorCard={card =>
              setHoverPreview(card ? { card, side: 'right', force: true } : null)
            }
            onSelectTarget={handleSelectTarget}
            onActivateAbility={handleActivateAbility}
            onStackTrigger={tr => {
              if (!tr.targetRequirement) {
                ctrl.dispatch({ type: 'STACK_TRIGGER', seatIdx: tr.controllerSeat, triggerId: tr.id });
                return;
              }
              const srcCard = tr.sourceCardId ? state.cards[tr.sourceCardId] : undefined;
              const targets = getLegalTargetsForRequirement(state, tr.controllerSeat, tr.targetRequirement, srcCard);
              if (targets.length === 0) {
                ctrl.dispatch({ type: 'STACK_TRIGGER', seatIdx: tr.controllerSeat, triggerId: tr.id });
                return;
              }
              setPendingCast(null);
              setPendingAbility(null);
              setPendingBlockerId(null);
              setPendingTrigger({ tr, targets });
            }}
            onOpenPrompt={pid => {
              setDismissedPromptIds(prev => {
                const next = new Set(prev);
                next.delete(pid);
                return next;
              });
            }}
            onStackContext={(e, item) => openCtxAt(e, { kind: 'stack', item })}
            onHoverStack={setHoveredStackId}
            onDispatch={ctrl.dispatch}
            onReportBug={card => setModal({ kind: 'bug', card })}
          />
        )}

        {/* Workspace-Wide Glowing SVG Arrows */}
        <svg className="arrows-svg" aria-hidden="true">
          <defs>
            <marker id="arrowAtk" markerWidth="9" markerHeight="9" refX="7" refY="3.5" orient="auto">
              <path d="M0,0 L8,3.5 L0,7 Z" fill="#ef4444" />
            </marker>
            <marker id="arrowBlk" markerWidth="9" markerHeight="9" refX="7" refY="3.5" orient="auto">
              <path d="M0,0 L8,3.5 L0,7 Z" fill="#38bdf8" />
            </marker>
            <marker id="arrowTgt" markerWidth="9" markerHeight="9" refX="7" refY="3.5" orient="auto">
              <path d="M0,0 L8,3.5 L0,7 Z" fill="#f59e0b" />
            </marker>
          </defs>
          {arrows.map(a => (
            <path key={a.key} d={a.d} className={a.cls} markerEnd={a.marker} />
          ))}
        </svg>
      </div>

      {/* Unified Object-Aware Context Menu (Never Browser Default!) */}
      {ctxMenu && (
        <div
          className="ctx-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={e => e.stopPropagation()}
          onContextMenu={e => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {ctxMenu.kind === 'card' && (() => {
            const liveCard = state.cards[ctxMenu.card.id] || ctxMenu.card;
            const liveDerived = state.derived.byCardId[liveCard.id];
            const activeFaceType = liveDerived?.typeLine || liveCard.faces?.[liveCard.activeFaceIndex || 0]?.typeLine || liveCard.typeLine;
            const isPw = liveDerived ? liveDerived.isPlaneswalker : /\bplaneswalker\b/i.test(activeFaceType);
            const isCre = liveDerived ? liveDerived.isCreature : /\bcreature\b/i.test(activeFaceType);
            const isOppStrict = state.rulesMode === 'STRICT' && liveCard.controllerSeat !== ctrl.activeControlSeat;
            if (isOppStrict) {
              return (
                <>
                  <div className="ctx-menu-title">{liveDerived?.name || liveCard.name} (Opponent)</div>
                  <button type="button" onClick={() => { setInspectedCard(liveCard); setCtxMenu(null); }}>
                    🔍 Inspect Card
                  </button>
                  <div className="ctx-sep" />
                  <button type="button" onClick={() => { setModal({ kind: 'bug', card: liveCard }); setCtxMenu(null); }}>
                    🐛 Flag Card Interaction
                  </button>
                </>
              );
            }
            return (
              <>
                <div className="ctx-menu-title">{liveDerived?.name || liveCard.name}</div>
                {liveCard.zone === 'battlefield' && (
                  <>
                    {getActivatableAbilities(state, ctxMenu.seatIdx, liveCard.id).map(st => (
                      <button
                        key={st.ability.actIdx}
                        type="button"
                        disabled={!st.canActivate}
                        title={st.reason || st.ability.effectText}
                        onClick={() => {
                          handleActivateAbility(liveCard, st);
                          setCtxMenu(null);
                        }}
                      >
                        {st.ability.kind === 'LOYALTY' ? '💎' : '⚡'} {st.ability.label || st.ability.costText}
                      </button>
                    ))}
                    {(!isPw || !isStrict) && (
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'TAP_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id }); setCtxMenu(null); }}>
                        {liveCard.tapped ? '🔄 Untap' : '↪️ Tap'}
                      </button>
                    )}
                    {!isPw && (
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'ACTIVATE_MANA_ABILITY', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id }); setCtxMenu(null); }}>
                        💎 Tap for Mana
                      </button>
                    )}
                    {(isCre || !isStrict) && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetSeat = state.players.find(p => p.seatIdx !== ctxMenu.seatIdx && !p.lost)?.seatIdx ?? 0;
                          ctrl.dispatch({ type: 'DECLARE_ATTACKER', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, targetKind: 'player', targetSeat });
                          setCtxMenu(null);
                        }}
                      >
                        ⚔️ Attack Opponent
                      </button>
                    )}
                    {(isCre || !isStrict) && Object.keys(state.combat.attackers).length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const firstAtk = Object.values(state.combat.attackers).find(a => a.targetSeat === ctxMenu.seatIdx);
                          if (firstAtk) ctrl.dispatch({ type: 'DECLARE_BLOCKER', seatIdx: ctxMenu.seatIdx, blockerId: liveCard.id, attackerId: firstAtk.attackerId });
                          setCtxMenu(null);
                        }}
                      >
                        🛡️ Block Incoming Attacker
                      </button>
                    )}
                    <div className="ctx-sep" />
                    <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_COUNTERS', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, counterType: '+1/+1', amount: 1 }); setCtxMenu(null); }}>
                      ➕ +1/+1 Counter
                    </button>
                    <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_COUNTERS', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, counterType: '-1/-1', amount: 1 }); setCtxMenu(null); }}>
                      ➖ -1/-1 Counter
                    </button>
                    {isPw && (
                      <>
                        <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_COUNTERS', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, counterType: 'Loyalty', amount: 1 }); setCtxMenu(null); }}>
                          💎 +1 Loyalty
                        </button>
                        <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_COUNTERS', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, counterType: 'Loyalty', amount: -1 }); setCtxMenu(null); }}>
                          💎 -1 Loyalty
                        </button>
                      </>
                    )}
                    {liveCard.faces && liveCard.faces.length > 1 && (
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'TRANSFORM_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id }); setCtxMenu(null); }}>
                        🔄 Transform
                      </button>
                    )}
                    {liveCard.isToken && (
                      <>
                        <div className="ctx-sep" />
                        <button
                          type="button"
                          onClick={() => {
                            ctrl.dispatch({
                              type: 'CREATE_TOKEN',
                              seatIdx: ctxMenu.seatIdx,
                              name: liveCard.name,
                              typeLine: liveCard.typeLine,
                              power: liveCard.basePower,
                              toughness: liveCard.baseToughness,
                              colors: liveCard.colors,
                              keywords: liveCard.keywords,
                              oracleText: liveCard.oracleText,
                              img: liveCard.img,
                              count: 1
                            });
                            setCtxMenu(null);
                          }}
                        >
                          🪙 Duplicate Token (+1)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            ctrl.dispatch({
                              type: 'CREATE_TOKEN',
                              seatIdx: ctxMenu.seatIdx,
                              name: liveCard.name,
                              typeLine: liveCard.typeLine,
                              power: liveCard.basePower,
                              toughness: liveCard.baseToughness,
                              colors: liveCard.colors,
                              keywords: liveCard.keywords,
                              oracleText: liveCard.oracleText,
                              img: liveCard.img,
                              count: 5
                            });
                            setCtxMenu(null);
                          }}
                        >
                          🪙 Duplicate Token (+5)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, toZone: 'exile' });
                            setCtxMenu(null);
                          }}
                        >
                          🗑️ Delete Token
                        </button>
                      </>
                    )}
                  </>
                )}
                {liveCard.zone === 'hand' && (
                  <>
                    <button type="button" onClick={() => { handleHandCardClick(liveCard); setCtxMenu(null); }}>
                      ✨ Cast / Play (Auto-Tap)
                    </button>
                    {!isStrict && (
                      <>
                        <button type="button" onClick={() => { ctrl.dispatch({ type: 'CAST_SPELL', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, payMana: false }); setCtxMenu(null); }}>
                          📚 Cast Free to Stack
                        </button>
                        <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, toZone: 'battlefield' }); setCtxMenu(null); }}>
                          ⬇️ Put Direct to Battlefield
                        </button>
                      </>
                    )}
                  </>
                )}
                {!isStrict && (
                  <>
                    <div className="ctx-sep" />
                    <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, toZone: 'graveyard' }); setCtxMenu(null); }}>
                      ☠️ Move to Graveyard
                    </button>
                    <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, toZone: 'exile' }); setCtxMenu(null); }}>
                      🚫 Move to Exile
                    </button>
                    <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, toZone: 'hand' }); setCtxMenu(null); }}>
                      ✋ Return to Hand
                    </button>
                    <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, toZone: 'library', position: 'top' }); setCtxMenu(null); }}>
                      ⬆️ Put on Top of Library
                    </button>
                    <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: liveCard.id, toZone: 'library', position: 'bottom' }); setCtxMenu(null); }}>
                      ⬇️ Put on Bottom of Library
                    </button>
                  </>
                )}
                <div className="ctx-sep" />
                <button type="button" onClick={() => { setModal({ kind: 'bug', card: liveCard }); setCtxMenu(null); }}>
                  🐛 Flag Card Interaction
                </button>
              </>
            );
          })()}

          {ctxMenu.kind === 'zone' && (() => {
            const p = state.players[ctxMenu.seatIdx];
            if (!p) return null;
            const zoneLabel = ctxMenu.zone.toUpperCase();
            const isOppStrict = state.rulesMode === 'STRICT' && ctxMenu.seatIdx !== ctrl.activeControlSeat;
            if (isOppStrict) {
              return (
                <>
                  <div className="ctx-menu-title">{p.name} &mdash; {zoneLabel} ({p.zones[ctxMenu.zone].length})</div>
                  {ctxMenu.zone === 'library' ? (
                    <button type="button" disabled>
                      🔒 Opponent&apos;s Library is Hidden
                    </button>
                  ) : (
                    <button type="button" onClick={() => { openZoneModal(ctxMenu.seatIdx, ctxMenu.zone); setCtxMenu(null); }}>
                      📂 Inspect {zoneLabel} (Read-Only)
                    </button>
                  )}
                </>
              );
            }
            const topCardId = p.zones[ctxMenu.zone][p.zones[ctxMenu.zone].length - 1];
            const topCard = topCardId ? state.cards[topCardId] : null;
            return (
              <>
                <div className="ctx-menu-title">{p.name} &mdash; {zoneLabel} ({p.zones[ctxMenu.zone].length})</div>
                {ctxMenu.zone === 'library' && (
                  isStrict ? (
                    <button type="button" disabled>
                      🔒 Library is Hidden (Use a Search/Scry Effect)
                    </button>
                  ) : (
                    <>
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'DRAW_CARD', seatIdx: ctxMenu.seatIdx, count: 1 }); setCtxMenu(null); }}>
                        🃏 Draw 1 Card
                      </button>
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'DRAW_CARD', seatIdx: ctxMenu.seatIdx, count: 3 }); setCtxMenu(null); }}>
                        🃏 Draw 3 Cards
                      </button>
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'DRAW_CARD', seatIdx: ctxMenu.seatIdx, count: 7 }); setCtxMenu(null); }}>
                        🃏 Draw 7 Cards
                      </button>
                      <div className="ctx-sep" />
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'MANUAL_SCRY_SURVEIL', seatIdx: ctxMenu.seatIdx, mode: 'scry', count: 1 }); setCtxMenu(null); }}>
                        🔮 Scry 1
                      </button>
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'MANUAL_SCRY_SURVEIL', seatIdx: ctxMenu.seatIdx, mode: 'scry', count: 2 }); setCtxMenu(null); }}>
                        🔮 Scry 2
                      </button>
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'MANUAL_SCRY_SURVEIL', seatIdx: ctxMenu.seatIdx, mode: 'surveil', count: 1 }); setCtxMenu(null); }}>
                        👁️ Surveil 1
                      </button>
                      <div className="ctx-sep" />
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'MILL_CARDS', seatIdx: ctxMenu.seatIdx, targetSeat: ctxMenu.seatIdx, count: 1 }); setCtxMenu(null); }}>
                        ☠️ Mill 1
                      </button>
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'MILL_CARDS', seatIdx: ctxMenu.seatIdx, targetSeat: ctxMenu.seatIdx, count: 3 }); setCtxMenu(null); }}>
                        ☠️ Mill 3
                      </button>
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'SHUFFLE_LIBRARY', seatIdx: ctxMenu.seatIdx, targetSeat: ctxMenu.seatIdx }); setCtxMenu(null); }}>
                        🔀 Shuffle Library
                      </button>
                      <div className="ctx-sep" />
                      <button type="button" onClick={() => { openZoneModal(ctxMenu.seatIdx, 'library'); setCtxMenu(null); }}>
                        🔍 Search / View Library
                      </button>
                    </>
                  )
                )}
                {ctxMenu.zone === 'graveyard' && (
                  <>
                    <button type="button" onClick={() => { openZoneModal(ctxMenu.seatIdx, 'graveyard'); setCtxMenu(null); }}>
                      📂 Open Graveyard
                    </button>
                    {!isStrict && topCard && (
                      <>
                        <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: topCard.id, toZone: 'hand' }); setCtxMenu(null); }}>
                          ✋ Return {topCard.name} to Hand
                        </button>
                        <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: topCard.id, toZone: 'battlefield' }); setCtxMenu(null); }}>
                          ⬆️ Reanimate {topCard.name}
                        </button>
                      </>
                    )}
                    {!isStrict && p.zones.graveyard.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          [...p.zones.graveyard].forEach(cid => ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: cid, toZone: 'exile' }));
                          setCtxMenu(null);
                        }}
                      >
                        🚫 Exile Entire Graveyard
                      </button>
                    )}
                  </>
                )}
                {ctxMenu.zone === 'exile' && (
                  <>
                    <button type="button" onClick={() => { openZoneModal(ctxMenu.seatIdx, 'exile'); setCtxMenu(null); }}>
                      📂 Open Exile Zone
                    </button>
                    {!isStrict && topCard && (
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'MOVE_CARD', seatIdx: ctxMenu.seatIdx, cardId: topCard.id, toZone: 'hand' }); setCtxMenu(null); }}>
                        ✋ Return {topCard.name} to Hand
                      </button>
                    )}
                  </>
                )}
                {ctxMenu.zone === 'command' && (
                  <>
                    <button type="button" onClick={() => { openZoneModal(ctxMenu.seatIdx, 'command'); setCtxMenu(null); }}>
                      📂 Open Command Zone
                    </button>
                    {p.zones.command[0] && (
                      <button type="button" onClick={() => { ctrl.dispatch({ type: 'CAST_SPELL', seatIdx: ctxMenu.seatIdx, cardId: p.zones.command[0], autoTap: true }); setCtxMenu(null); }}>
                        👑 Cast Commander (Auto-Tap)
                      </button>
                    )}
                  </>
                )}
              </>
            );
          })()}

          {ctxMenu.kind === 'player' && (() => {
            const p = state.players[ctxMenu.seatIdx];
            if (!p) return null;
            const isOppStrict = state.rulesMode === 'STRICT' && p.seatIdx !== ctrl.activeControlSeat;
            if (isOppStrict) {
              return (
                <>
                  <div className="ctx-menu-title">S{p.seatIdx + 1}: {p.name} ({p.life} life)</div>
                  <button type="button" onClick={() => { openZoneModal(p.seatIdx, 'graveyard'); setCtxMenu(null); }}>
                    📂 Inspect Public Zones (GY / Exile)
                  </button>
                  {ctrl.mode === 'WS' && (
                    <button type="button" onClick={() => { ctrl.sendServerMsg({ type: 'TAKEOVER_WITH_AI', roomId: ctrl.roomId, seatIdx: p.seatIdx }); setCtxMenu(null); }}>
                      🤖 Hand Seat to AI Bot
                    </button>
                  )}
                </>
              );
            }
            return (
              <>
                <div className="ctx-menu-title">S{p.seatIdx + 1}: {p.name} ({p.life} life)</div>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADJUST_LIFE', seatIdx: ctrl.activeControlSeat, targetSeat: p.seatIdx, delta: 1 }); setCtxMenu(null); }}>
                  ❤️ +1 Life
                </button>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADJUST_LIFE', seatIdx: ctrl.activeControlSeat, targetSeat: p.seatIdx, delta: 5 }); setCtxMenu(null); }}>
                  ❤️ +5 Life
                </button>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADJUST_LIFE', seatIdx: ctrl.activeControlSeat, targetSeat: p.seatIdx, delta: -1 }); setCtxMenu(null); }}>
                  💔 -1 Life
                </button>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADJUST_LIFE', seatIdx: ctrl.activeControlSeat, targetSeat: p.seatIdx, delta: -5 }); setCtxMenu(null); }}>
                  💔 -5 Life
                </button>
                <div className="ctx-sep" />
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_PLAYER_COUNTERS', seatIdx: ctrl.activeControlSeat, targetSeat: p.seatIdx, counterType: 'poison', amount: 1 }); setCtxMenu(null); }}>
                  ☣️ +1 Poison Counter
                </button>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_PLAYER_COUNTERS', seatIdx: ctrl.activeControlSeat, targetSeat: p.seatIdx, counterType: 'poison', amount: -1 }); setCtxMenu(null); }}>
                  ☣️ -1 Poison Counter
                </button>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_PLAYER_COUNTERS', seatIdx: ctrl.activeControlSeat, targetSeat: p.seatIdx, counterType: 'energy', amount: 1 }); setCtxMenu(null); }}>
                  ⚡ +1 Energy Counter
                </button>
                <div className="ctx-sep" />
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'UNTAP_ALL', seatIdx: ctrl.activeControlSeat, targetSeat: p.seatIdx }); setCtxMenu(null); }}>
                  🔄 Untap All Permanents
                </button>
                {ctrl.mode === 'LOCAL' && state.rulesMode === 'SANDBOX' && (
                  <button type="button" onClick={() => { ctrl.setActiveControlSeat(p.seatIdx); setCtxMenu(null); }}>
                    🎮 Control Seat {p.seatIdx + 1}
                  </button>
                )}
                {ctrl.mode === 'WS' && (
                  <button type="button" onClick={() => { ctrl.sendServerMsg({ type: 'TAKEOVER_WITH_AI', roomId: ctrl.roomId, seatIdx: p.seatIdx }); setCtxMenu(null); }}>
                    🤖 Hand Seat to AI Bot
                  </button>
                )}
              </>
            );
          })()}

          {ctxMenu.kind === 'stack' && (
            <>
              <div className="ctx-menu-title">Stack: {ctxMenu.item.name}</div>
              {state.rulesMode === 'STRICT' ? (
                <button
                  type="button"
                  disabled={state.priority.holderSeat !== ctrl.activeControlSeat}
                  onClick={() => { ctrl.dispatch({ type: 'PASS_PRIORITY', seatIdx: ctrl.activeControlSeat }); setCtxMenu(null); }}
                >
                  ✅ Pass Priority (F2)
                </button>
              ) : (
                <>
                  <button type="button" onClick={() => { ctrl.dispatch({ type: 'RESOLVE_TOP_STACK', seatIdx: ctrl.activeControlSeat }); setCtxMenu(null); }}>
                    ✅ Resolve Top of Stack
                  </button>
                  <button type="button" onClick={() => { ctrl.dispatch({ type: 'COUNTER_STACK_ITEM', seatIdx: ctrl.activeControlSeat, stackId: ctxMenu.item.id }); setCtxMenu(null); }}>
                    🚫 Counter (to Graveyard)
                  </button>
                  <button type="button" onClick={() => { ctrl.dispatch({ type: 'COUNTER_STACK_ITEM', seatIdx: ctrl.activeControlSeat, stackId: ctxMenu.item.id, toExile: true }); setCtxMenu(null); }}>
                    ✨ Counter &amp; Exile
                  </button>
                </>
              )}
              {ctxMenu.item.triggerKey && (
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'TOGGLE_YIELD_TRIGGER', seatIdx: ctrl.activeControlSeat, triggerKey: ctxMenu.item.triggerKey! }); setCtxMenu(null); }}>
                  ⏭️ Toggle Always Yield
                </button>
              )}
            </>
          )}

          {ctxMenu.kind === 'mana' && (
            <>
              <div className="ctx-menu-title">{ctxMenu.label} Mana ({activeSeatObj.manaPool[ctxMenu.manaType]})</div>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_MANA', seatIdx: ctrl.activeControlSeat, manaType: ctxMenu.manaType, amount: 1 }); setCtxMenu(null); }}>
                ➕ Add +1 {ctxMenu.label}
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_MANA', seatIdx: ctrl.activeControlSeat, manaType: ctxMenu.manaType, amount: 3 }); setCtxMenu(null); }}>
                ➕ Add +3 {ctxMenu.label}
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_MANA', seatIdx: ctrl.activeControlSeat, manaType: ctxMenu.manaType, amount: -1 }); setCtxMenu(null); }}>
                ➖ Remove 1 {ctxMenu.label}
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'ADD_MANA', seatIdx: ctrl.activeControlSeat, manaType: ctxMenu.manaType, amount: -activeSeatObj.manaPool[ctxMenu.manaType] }); setCtxMenu(null); }}>
                🧹 Clear {ctxMenu.label}
              </button>
              <div className="ctx-sep" />
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'EMPTY_MANA_POOL', seatIdx: ctrl.activeControlSeat }); setCtxMenu(null); }}>
                🌊 Empty Entire Mana Pool
              </button>
            </>
          )}

          {ctxMenu.kind === 'step' && (() => {
            const stop = state.priority.stops[ctrl.activeControlSeat]?.[ctxMenu.step];
            const ownOn = Boolean(stop?.ownTurn);
            const oppOn = Boolean(stop?.oppTurn);
            return (
              <>
                <div className="ctx-menu-title">Step Stop: {STEP_SHORT[ctxMenu.step]}</div>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'SET_STEP_STOP', seatIdx: ctrl.activeControlSeat, step: ctxMenu.step, ownTurn: !ownOn, oppTurn: oppOn }); setCtxMenu(null); }}>
                  {ownOn ? '✓ Stop on My Turn' : '○ Stop on My Turn'}
                </button>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'SET_STEP_STOP', seatIdx: ctrl.activeControlSeat, step: ctxMenu.step, ownTurn: ownOn, oppTurn: !oppOn }); setCtxMenu(null); }}>
                  {oppOn ? '✓ Stop on Opponents\' Turns' : '○ Stop on Opponents\' Turns'}
                </button>
                <button type="button" onClick={() => { ctrl.dispatch({ type: 'SET_STEP_STOP', seatIdx: ctrl.activeControlSeat, step: ctxMenu.step, ownTurn: false, oppTurn: false }); setCtxMenu(null); }}>
                  ✕ Clear Stops Here
                </button>
              </>
            );
          })()}

          {ctxMenu.kind === 'table' && (() => {
            const targetSeat = isStrict ? ctrl.activeControlSeat : ctxMenu.seatIdx;
            if (isStrict) {
              return (
                <>
                  <div className="ctx-menu-title">Table Actions (S{targetSeat + 1})</div>
                  <button
                    type="button"
                    disabled={!canNavigatePrio}
                    onClick={() => { ctrl.dispatch({ type: 'PASS_PRIORITY', seatIdx: ctrl.activeControlSeat }); setCtxMenu(null); }}
                  >
                    ✅ Pass Priority (F2)
                  </button>
                  <button
                    type="button"
                    onClick={() => { ctrl.dispatch({ type: 'TOGGLE_HOLD_PRIORITY', seatIdx: ctrl.activeControlSeat }); setCtxMenu(null); }}
                  >
                    {state.priority.holdPrioritySeats.includes(ctrl.activeControlSeat) ? '✋ Release Hold Priority' : '✋ Hold Priority'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { ctrl.dispatch({ type: 'TOGGLE_YIELD_TURN', seatIdx: ctrl.activeControlSeat }); setCtxMenu(null); }}
                  >
                    {isYielded ? '⏭️ Cancel Yield Turn (F6)' : '⏭️ Yield Until End of Turn (F6)'}
                  </button>
                  <div className="ctx-sep" />
                  <button
                    type="button"
                    disabled={!canPassTurn}
                    onClick={() => { ctrl.dispatch({ type: 'PASS_TURN', seatIdx: ctrl.activeControlSeat }); setCtxMenu(null); }}
                  >
                    ➡️ Pass Turn
                  </button>
                </>
              );
            }
            return (
            <>
              <div className="ctx-menu-title">Table Actions (S{targetSeat + 1})</div>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'DRAW_CARD', seatIdx: targetSeat, count: 1 }); setCtxMenu(null); }}>
                🃏 Draw a Card (D)
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'UNTAP_ALL', seatIdx: ctrl.activeControlSeat, targetSeat }); setCtxMenu(null); }}>
                🔄 Untap All Permanents
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'MANUAL_SCRY_SURVEIL', seatIdx: targetSeat, mode: 'scry', count: 1 }); setCtxMenu(null); }}>
                🔮 Scry 1
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'MANUAL_SCRY_SURVEIL', seatIdx: targetSeat, mode: 'surveil', count: 1 }); setCtxMenu(null); }}>
                👁️ Surveil 1
              </button>
              <div className="ctx-sep" />
              <button type="button" onClick={() => { setModal({ kind: 'token' }); setCtxMenu(null); }}>
                🪙 Token Search / Custom Token...
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'CREATE_TOKEN', seatIdx: targetSeat, name: 'Soldier', typeLine: 'Token Creature — Soldier', power: '1', toughness: '1', count: 1 }); setCtxMenu(null); }}>
                🛡️ Quick 1/1 Soldier Token
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'CREATE_TOKEN', seatIdx: targetSeat, name: 'Treasure', typeLine: 'Token Artifact — Treasure', oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.', count: 1 }); setCtxMenu(null); }}>
                💰 Create Treasure Token
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'CREATE_TOKEN', seatIdx: targetSeat, name: 'Gold', typeLine: 'Token Artifact — Gold', oracleText: 'Sacrifice this artifact: Add one mana of any color.', count: 1 }); setCtxMenu(null); }}>
                🪙 Create Gold Token
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'CREATE_TOKEN', seatIdx: targetSeat, name: 'Powerstone', typeLine: 'Token Artifact — Powerstone', oracleText: "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.", count: 1 }); setCtxMenu(null); }}>
                💎 Create Powerstone Token
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'CREATE_TOKEN', seatIdx: targetSeat, name: 'Clue', typeLine: 'Token Artifact — Clue', count: 1 }); setCtxMenu(null); }}>
                🔍 Create Clue Token
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'CREATE_TOKEN', seatIdx: targetSeat, name: 'Food', typeLine: 'Token Artifact — Food', count: 1 }); setCtxMenu(null); }}>
                🍎 Create Food Token
              </button>
              <div className="ctx-sep" />
              <button type="button" onClick={() => { setModal({ kind: 'sandbox' }); setCtxMenu(null); }}>
                🧪 Spawn Any Card (Sandbox)
              </button>
              <button type="button" onClick={() => { ctrl.dispatch({ type: 'PASS_TURN', seatIdx: ctrl.activeControlSeat }); setCtxMenu(null); }}>
                ➡️ Pass Turn
              </button>
            </>
            );
          })()}
        </div>
      )}

      {/* Modals */}
      {modal?.kind === 'zones' && (
        <ZoneDrawerModal state={state} seatIdx={modal.seatIdx} viewerSeat={ctrl.activeControlSeat} initialZone={modal.tab} onDispatch={ctrl.dispatch} onInspect={setInspectedCard} onClose={() => setModal(null)} />
      )}
      {modal?.kind === 'deck' && (
        <DeckbuilderModal state={state} defaultSeat={ctrl.activeControlSeat} onDispatch={ctrl.dispatch} onToast={ctrl.showToast} onClose={() => setModal(null)} />
      )}
      {modal?.kind === 'sandbox' && (
        <SandboxModal state={state} seatIdx={ctrl.activeControlSeat} onDispatch={ctrl.dispatch} onLoadSnapshot={ctrl.loadSnapshotState} onToast={ctrl.showToast} onClose={() => setModal(null)} />
      )}
      {modal?.kind === 'bug' && (
        <BugReporterModal state={state} flaggedCard={modal.card} replayBundle={ctrl.exportReplayBundle()} onToast={ctrl.showToast} onClose={() => setModal(null)} />
      )}
      {modal?.kind === 'token' && (
        <TokenCreatorModal state={state} defaultSeat={ctrl.activeControlSeat} onDispatch={ctrl.dispatch} onToast={ctrl.showToast} onClose={() => setModal(null)} />
      )}
      {pendingModalSpell && (
        <ModalSpellPickerModal
          state={state}
          seatIdx={ctrl.activeControlSeat}
          card={pendingModalSpell.card}
          options={pendingModalSpell.options}
          onPickMode={idx => handlePickModalMode(pendingModalSpell.card, idx)}
          onClose={() => setPendingModalSpell(null)}
        />
      )}
      {activeMulliganPrompt && (
        <OpeningHandModal
          key={`${activeMulliganPrompt.id}_${activeMulliganPrompt.mulligansTaken}`}
          state={state}
          prompt={activeMulliganPrompt}
          onDispatch={ctrl.dispatch}
          onInspect={setInspectedCard}
          onClose={() => setDismissedPromptIds(prev => new Set(prev).add(activeMulliganPrompt.id))}
        />
      )}
      {activeHandChoicePrompt && (
        <HandChoiceModal
          key={activeHandChoicePrompt.id}
          state={state}
          prompt={activeHandChoicePrompt}
          onDispatch={ctrl.dispatch}
          onInspect={setInspectedCard}
          onClose={() => setDismissedPromptIds(prev => new Set(prev).add(activeHandChoicePrompt.id))}
        />
      )}
      {activeScryPrompt && (
        <ScrySurveilModal
          key={activeScryPrompt.id}
          state={state}
          prompt={activeScryPrompt}
          onDispatch={ctrl.dispatch}
          onInspect={setInspectedCard}
          onClose={() => setDismissedPromptIds(prev => new Set(prev).add(activeScryPrompt.id))}
        />
      )}
      {activeTutorPrompt && (
        <TutorLibraryModal
          key={activeTutorPrompt.id}
          state={state}
          prompt={activeTutorPrompt}
          onDispatch={ctrl.dispatch}
          onInspect={setInspectedCard}
          onClose={() => setDismissedPromptIds(prev => new Set(prev).add(activeTutorPrompt.id))}
        />
      )}
      {activeChoicePrompt && (
        <ChoicePromptModal
          key={activeChoicePrompt.id}
          state={state}
          prompt={activeChoicePrompt}
          onDispatch={ctrl.dispatch}
          onClose={() => setDismissedPromptIds(prev => new Set(prev).add(activeChoicePrompt.id))}
        />
      )}
      {(() => {
        const matchAutoKey = `${state.id}_${state.match.gameNumber}_${state.match.status}`;
        const autoOpenMatch =
          (state.match.status === 'BETWEEN_GAMES' || state.match.status === 'COMPLETE') &&
          !modal &&
          dismissedMatchKey !== matchAutoKey;
        if (modal?.kind !== 'match' && !autoOpenMatch) return null;
        return (
          <MatchControlModal
            state={state}
            activeControlSeat={ctrl.activeControlSeat}
            isLocal={ctrl.mode === 'LOCAL'}
            onDispatch={ctrl.dispatch}
            onOpenDeckbuilder={() => {
              setDismissedMatchKey(matchAutoKey);
              setModal({ kind: 'deck' });
            }}
            onRematch={() => {
              setModal(null);
              setDismissedMatchKey(null);
              ctrl.startLocalGame({
                format: state.format,
                bestOf: state.match.bestOf,
                rulesMode: state.rulesMode,
                players: state.players.map(p => ({ name: p.name, isAI: p.isAI }))
              });
            }}
            onLeaveToLobby={() => {
              setModal(null);
              ctrl.leaveToLobby();
            }}
            onClose={() => {
              if (modal?.kind === 'match') setModal(null);
              if (state.match.status !== 'IN_GAME') setDismissedMatchKey(matchAutoKey);
            }}
          />
        );
      })()}
    </div>
  );
};
