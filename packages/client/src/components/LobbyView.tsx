import React, { useState } from 'react';
import { FORMAT_RULES, type GameFormat, type MatchBestOf } from '@mind-sculptor/engine';
import { getDefaultWsUrl, type LobbyRoomSummary } from '../store/useGameController.js';

interface LobbyViewProps {
  onLaunchLocal: (opts: {
    format: GameFormat;
    bestOf: MatchBestOf;
    players: Array<{ name: string; isAI?: boolean }>;
  }) => void;
  wsConnected: boolean;
  lobbyRooms: LobbyRoomSummary[];
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onConnectServer: (url: string, playerName: string) => void;
  onSendServerMsg: (payload: Record<string, unknown>) => void;
}

const FORMAT_GROUPS: Array<{ label: string; category: 'constructed60' | 'limited' | 'commander' | 'sandbox' }> = [
  { label: '60-Card Constructed (1v1)', category: 'constructed60' },
  { label: 'Limited (1v1)', category: 'limited' },
  { label: 'Commander', category: 'commander' },
  { label: 'Sandbox', category: 'sandbox' }
];

export const LobbyView: React.FC<LobbyViewProps> = ({
  onLaunchLocal,
  wsConnected,
  lobbyRooms,
  isFullscreen,
  onToggleFullscreen,
  onConnectServer,
  onSendServerMsg
}) => {
  const [playerName, setPlayerName] = useState('Pilot 1');
  const [format, setFormat] = useState<GameFormat>('STANDARD');
  const [bestOf, setBestOf] = useState<MatchBestOf>(() => FORMAT_RULES.STANDARD.defaultBestOf);
  const [wsUrl, setWsUrl] = useState(() => getDefaultWsUrl());
  const [roomName, setRoomName] = useState('Match Table');
  const [bracket, setBracket] = useState('Competitive');
  const [turnTimerSec, setTurnTimerSec] = useState(120);
  const [filterFmt, setFilterFmt] = useState<string>('ALL');

  const rules = FORMAT_RULES[format];
  const isMultiplayerPod = rules.maxSeats > 2;
  const effectiveBestOf: MatchBestOf = isMultiplayerPod ? 1 : bestOf;
  const aiCount = Math.max(1, rules.maxSeats - 1);
  const filteredRooms = lobbyRooms.filter(r => filterFmt === 'ALL' || r.format === filterFmt);

  const handleFormatChange = (nextFormat: GameFormat) => {
    setFormat(nextFormat);
    setBestOf(FORMAT_RULES[nextFormat].defaultBestOf);
  };

  return (
    <div className="lobby-wrap">
      <div className="lobby-card">
        <div className="lobby-header">
          <div>
            <h1 className="lobby-title">Mind Sculptor</h1>
            <p className="lobby-sub">
              Deterministic 4-Pipeline MTG Rules Engine (CR 614 / 613 / 704 / APNAP) &bull; Zero-Install Browser Client
            </p>
          </div>
          <div className="lobby-row">
            <span className="badge live">Engine v2.0</span>
            <span className="badge accent">{wsConnected ? 'Server Online' : 'Offline Ready'}</span>
            {onToggleFullscreen && (
              <button type="button" onClick={onToggleFullscreen} title="Toggle Fullscreen (F)">
                {isFullscreen ? '🗗 Exit Fullscreen' : '⛶ Fullscreen'}
              </button>
            )}
          </div>
        </div>

        {/* Unified Match Configuration Bar */}
        <div className="lobby-row" style={{ flexWrap: 'wrap', gap: 12 }}>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>
            Player Name:
            <input
              style={{ marginLeft: 8, width: 165 }}
              value={playerName}
              onChange={e => setPlayerName(e.target.value)}
            />
          </label>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>
            Format:
            <select
              aria-label="Format"
              style={{ marginLeft: 8 }}
              value={format}
              onChange={e => handleFormatChange(e.target.value as GameFormat)}
            >
              {FORMAT_GROUPS.map(group => {
                const fmts = (Object.keys(FORMAT_RULES) as GameFormat[]).filter(
                  f => FORMAT_RULES[f].category === group.category
                );
                if (!fmts.length) return null;
                return (
                  <optgroup key={group.category} label={group.label}>
                    {fmts.map(f => {
                      const r = FORMAT_RULES[f];
                      return (
                        <option key={f} value={f}>
                          {r.label} ({r.startingLife} life{r.defaultBestOf > 1 ? `, Bo${r.defaultBestOf}` : ''})
                        </option>
                      );
                    })}
                  </optgroup>
                );
              })}
            </select>
          </label>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>
            Match:
            <select
              aria-label="Match Length"
              style={{ marginLeft: 8 }}
              value={effectiveBestOf}
              disabled={isMultiplayerPod}
              onChange={e => setBestOf(Number(e.target.value) as MatchBestOf)}
            >
              <option value={3}>Best of 3 (First to 2)</option>
              <option value={1}>Best of 1 (Single Game)</option>
              <option value={5}>Best of 5 (First to 3)</option>
            </select>
          </label>
          <div className="lobby-row" style={{ marginLeft: 'auto' }}>
            <span className="badge">{rules.startingLife} Life</span>
            <span className="badge">{rules.exactDeckSize ? `${rules.exactDeckSize} Cards` : `${rules.minDeckSize}+ Cards`}</span>
            <span className="badge accent">
              {effectiveBestOf > 1 ? `Bo${effectiveBestOf} (First to ${Math.floor(effectiveBestOf / 2) + 1})` : 'Single Game'}
            </span>
          </div>
        </div>

        <div className="lobby-grid">
          {/* Box 1: Solo, Fishbowl & AI Match */}
          <div className="lobby-box">
            <h3>1. Solo, Fishbowl &amp; AI Match</h3>
            <p>
              Launch immediately in-browser using the selected format and match structure above—zero server required. Supports Best-of-3 matches with draws, play/draw choices, and sideboarding between games.
            </p>
            <div className="lobby-btn-col">
              <button
                type="button"
                className="primary"
                onClick={() =>
                  onLaunchLocal({
                    format,
                    bestOf: effectiveBestOf,
                    players: [
                      { name: playerName || 'Pilot 1', isAI: false },
                      ...Array.from({ length: aiCount }, (_, idx) => ({
                        name: aiCount === 1 ? 'AI Opponent' : `AI Seat ${idx + 2}`,
                        isAI: true
                      }))
                    ]
                  })
                }
              >
                Play vs AI &mdash; {rules.label} ({effectiveBestOf > 1 ? `Bo${effectiveBestOf}` : `${rules.maxSeats}P`})
              </button>
              <button
                type="button"
                className="success"
                onClick={() =>
                  onLaunchLocal({
                    format,
                    bestOf: 1,
                    players: [{ name: playerName || 'Pilot 1', isAI: false }]
                  })
                }
              >
                🐟 Fishbowl (Solo Test &mdash; {rules.label})
              </button>
              <button
                type="button"
                onClick={() =>
                  onLaunchLocal({
                    format,
                    bestOf: effectiveBestOf,
                    players: Array.from({ length: rules.maxSeats }, (_, i) => ({
                      name: i === 0 ? (playerName || 'Seat 1') : `Seat ${i + 1}`,
                      isAI: false
                    }))
                  })
                }
              >
                Local Multi-Seat Table ({rules.label}, {rules.maxSeats} seats)
              </button>
            </div>
          </div>

          {/* Box 2: Multiplayer Lobbies & Draft/Sealed */}
          <div className="lobby-box">
            <h3>2. Multiplayer Lobbies &amp; Draft Pods</h3>
            <p>
              Connect to the game server for hidden-information security, Best-of-3 matches, reconnection tokens, AI drop-in takeover, and native Cube/Set Drafting.
            </p>
            <div className="lobby-row">
              <input
                style={{ flex: 1, minWidth: 140 }}
                value={wsUrl}
                onChange={e => setWsUrl(e.target.value)}
                placeholder="ws://127.0.0.1:8787"
              />
              <button
                type="button"
                className={wsConnected ? 'success' : 'primary'}
                onClick={() => onConnectServer(wsUrl, playerName || 'Pilot')}
              >
                {wsConnected ? 'Reconnect' : 'Connect'}
              </button>
            </div>

            {wsConnected && (
              <>
                <div className="lobby-row">
                  <input
                    style={{ flex: 1 }}
                    value={roomName}
                    onChange={e => setRoomName(e.target.value)}
                    placeholder="Lobby title"
                  />
                  <select value={bracket} onChange={e => setBracket(e.target.value)}>
                    <option>Casual</option>
                    <option>Competitive</option>
                    <option>Bracket 2 (Core)</option>
                    <option>Bracket 3 (Upgraded)</option>
                    <option>Bracket 4 (Optimized)</option>
                    <option>cEDH</option>
                  </select>
                </div>
                <div className="lobby-row">
                  <button
                    type="button"
                    className="primary"
                    onClick={() =>
                      onSendServerMsg({
                        type: 'CREATE_ROOM',
                        name: roomName,
                        format,
                        bestOf: effectiveBestOf,
                        bracket,
                        turnTimerSec,
                        allowSpectators: true
                      })
                    }
                  >
                    + Create {rules.label} Lobby{effectiveBestOf > 1 ? ` (Bo${effectiveBestOf})` : ''}
                  </button>
                  <button
                    type="button"
                    className="warn"
                    onClick={() => onSendServerMsg({ type: 'CREATE_DRAFT', seats: 4, setName: 'Vintage Cube' })}
                  >
                    Start 4-Pod Cube Draft
                  </button>
                  <select
                    value={turnTimerSec}
                    onChange={e => setTurnTimerSec(Number(e.target.value))}
                    title="Turn timer"
                  >
                    <option value={60}>60s</option>
                    <option value={120}>120s</option>
                    <option value={300}>5m</option>
                  </select>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Live Lobbies Table when connected */}
        {wsConnected && (
          <div className="lobby-box">
            <div className="lobby-row" style={{ justifyContent: 'space-between' }}>
              <h3>Open Lobbies ({filteredRooms.length})</h3>
              <div className="lobby-row">
                <select value={filterFmt} onChange={e => setFilterFmt(e.target.value)}>
                  <option value="ALL">All Formats</option>
                  {(Object.keys(FORMAT_RULES) as GameFormat[]).map(f => (
                    <option key={f} value={f}>{FORMAT_RULES[f].label}</option>
                  ))}
                </select>
                <button type="button" onClick={() => onSendServerMsg({ type: 'LIST_ROOMS' })}>Refresh</button>
              </div>
            </div>
            {filteredRooms.length === 0 ? (
              <p>No active rooms yet—click <strong>+ Create Lobby</strong> above to host one.</p>
            ) : (
              filteredRooms.map(r => (
                <div key={r.roomId} className="lobby-row" style={{ justifyContent: 'space-between', padding: '6px 8px', background: '#0b1220', borderRadius: 8 }}>
                  <div>
                    <strong>{r.name}</strong>{' '}
                    <span className="badge">{FORMAT_RULES[r.format]?.label || r.format}</span>{' '}
                    {r.bestOf && r.bestOf > 1 && <span className="badge live">Bo{r.bestOf}</span>}{' '}
                    <span className="badge accent">{r.bracket}</span>{' '}
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                      {r.players.length}/{r.maxSeats} seats &bull; {r.turnTimerSec}s timer
                    </span>
                  </div>
                  <div className="lobby-row">
                    <button type="button" className="primary" onClick={() => onSendServerMsg({ type: 'JOIN_ROOM', roomId: r.roomId })}>
                      Join
                    </button>
                    {r.allowSpectators && (
                      <button type="button" onClick={() => onSendServerMsg({ type: 'SPECTATE_ROOM', roomId: r.roomId })}>
                        Spectate
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
