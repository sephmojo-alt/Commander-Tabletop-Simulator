import React, { useState } from 'react';
import { FORMAT_RULES, type GameFormat } from '@mind-sculptor/engine';
import { getDefaultWsUrl, type LobbyRoomSummary } from '../store/useGameController.js';

interface LobbyViewProps {
  onLaunchLocal: (opts: { format: GameFormat; players: Array<{ name: string; isAI?: boolean }>; preset?: string }) => void;
  wsConnected: boolean;
  lobbyRooms: LobbyRoomSummary[];
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onConnectServer: (url: string, playerName: string) => void;
  onSendServerMsg: (payload: Record<string, unknown>) => void;
}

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
  const [format, setFormat] = useState<GameFormat>('MODERN');
  const [wsUrl, setWsUrl] = useState(() => getDefaultWsUrl());
  const [roomName, setRoomName] = useState('Casual Pod');
  const [bracket, setBracket] = useState('Bracket 3 (Upgraded)');
  const [turnTimerSec, setTurnTimerSec] = useState(120);
  const [filterFmt, setFilterFmt] = useState<string>('ALL');

  const rules = FORMAT_RULES[format];
  const filteredRooms = lobbyRooms.filter(r => filterFmt === 'ALL' || r.format === filterFmt);

  return (
    <div className="lobby-wrap">
      <div className="lobby-card">
        <div className="lobby-header">
          <div>
            <h1 className="lobby-title">Mind Sculptor</h1>
            <p className="lobby-sub">
              Deterministic 4-Pipeline MTG Rules Engine (CR 614 / 613 / 704 / APNAP) &bull; Zero-Install Browser Client &bull; Authoritative Server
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

        <div className="lobby-row">
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>
            Player Name:
            <input
              style={{ marginLeft: 8, width: 170 }}
              value={playerName}
              onChange={e => setPlayerName(e.target.value)}
            />
          </label>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>
            Format:
            <select
              style={{ marginLeft: 8 }}
              value={format}
              onChange={e => setFormat(e.target.value as GameFormat)}
            >
              {(Object.keys(FORMAT_RULES) as GameFormat[]).map(f => (
                <option key={f} value={f}>{FORMAT_RULES[f].label} ({FORMAT_RULES[f].startingLife} life)</option>
              ))}
            </select>
          </label>
        </div>

        <div className="lobby-grid">
          {/* Box 1: Instant Solo / AI / Local Play */}
          <div className="lobby-box">
            <h3>1. Solo, Goldfish &amp; Heuristic AI</h3>
            <p>
              Launch instantly in-browser with the deterministic rules engine—zero server required. Test decks solo, run 1v1 against a Forge-style heuristic AI bot, or fill a 4-player Commander pod with AI opponents.
            </p>
            <div className="lobby-btn-col">
              <button
                type="button"
                className="primary"
                onClick={() =>
                  onLaunchLocal({
                    format,
                    players: [
                      { name: playerName || 'Pilot 1', isAI: false },
                      { name: 'AI Opponent', isAI: true }
                    ]
                  })
                }
              >
                Play 1v1 vs AI Bot ({rules.label})
              </button>
              <button
                type="button"
                className="success"
                onClick={() =>
                  onLaunchLocal({
                    format: 'CALI_COMMANDER',
                    players: [
                      { name: playerName || 'Pilot 1', isAI: false },
                      { name: 'AI Opponent', isAI: true }
                    ]
                  })
                }
              >
                Play 1v1 Cali Commander vs AI (30 Life)
              </button>
              <button
                type="button"
                className="success"
                onClick={() =>
                  onLaunchLocal({
                    format: 'COMMANDER_4',
                    players: [
                      { name: playerName || 'Pilot 1', isAI: false },
                      { name: 'AI Seat 2', isAI: true },
                      { name: 'AI Seat 3', isAI: true },
                      { name: 'AI Seat 4', isAI: true }
                    ]
                  })
                }
              >
                4-Player Commander Pod (vs 3 AI Bots)
              </button>
              <button
                type="button"
                onClick={() =>
                  onLaunchLocal({
                    format,
                    players: Array.from({ length: rules.maxSeats }, (_, i) => ({
                      name: i === 0 ? (playerName || 'Seat 1') : `Seat ${i + 1}`,
                      isAI: false
                    }))
                  })
                }
              >
                Local Multi-Seat Goldfish / Solitaire ({rules.maxSeats} seats)
              </button>
            </div>
          </div>

          {/* Box 2: Judge Ruling & Combo Sandbox */}
          <div className="lobby-box">
            <h3>2. Rules &amp; Combo Sandbox</h3>
            <p>
              Spawn any Scryfall card, edit life/counters, save/load deterministic state JSON, or test famous MTG judge interactions immediately with 1 click:
            </p>
            <div className="lobby-btn-col">
              <button
                type="button"
                onClick={() =>
                  onLaunchLocal({
                    format: 'MODERN',
                    players: [{ name: playerName || 'Seat 1' }, { name: 'Seat 2' }],
                    preset: 'BLOOD_MOON_URBORG'
                  })
                }
              >
                Preset: Blood Moon + Urborg (CR 613.8)
              </button>
              <button
                type="button"
                onClick={() =>
                  onLaunchLocal({
                    format: 'MODERN',
                    players: [{ name: playerName || 'Seat 1' }, { name: 'Seat 2' }],
                    preset: 'SCALES_DOUBLING'
                  })
                }
              >
                Preset: Hardened Scales + Doubling Season (CR 616.1)
              </button>
              <button
                type="button"
                onClick={() =>
                  onLaunchLocal({
                    format: 'LEGACY',
                    players: [{ name: playerName || 'Seat 1' }, { name: 'Seat 2' }],
                    preset: 'OPALESCENCE_HUMILITY'
                  })
                }
              >
                Preset: Opalescence + Humility (CR 613.6)
              </button>
              <button
                type="button"
                className="primary"
                onClick={() =>
                  onLaunchLocal({
                    format: 'LEGACY',
                    players: [{ name: playerName || 'Seat 1' }, { name: 'Seat 2' }],
                    preset: 'PLANESWALKER_EQUIP_FETCH'
                  })
                }
              >
                Preset: Planeswalker, Equip &amp; Fetchland
              </button>
            </div>
          </div>

          {/* Box 3: Authoritative WebSocket Multiplayer & Draft/Sealed */}
          <div className="lobby-box">
            <h3>3. Multiplayer Lobbies &amp; Draft Pods</h3>
            <p>
              Connect to the Node.js Authoritative WebSocket Server for anti-cheat hidden-info protection, reconnection tokens, AI drop-in takeover, and native Cube/Set Drafting.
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
                    <option>Bracket 2 (Core)</option>
                    <option>Bracket 3 (Upgraded)</option>
                    <option>Bracket 4 (Optimized)</option>
                    <option>cEDH / Competitive</option>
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
                        bracket,
                        turnTimerSec,
                        allowSpectators: true
                      })
                    }
                  >
                    + Create Lobby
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
              <h3>Open Authoritative Lobbies ({filteredRooms.length})</h3>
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
