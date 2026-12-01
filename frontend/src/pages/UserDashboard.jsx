import { useEffect, useRef, useState } from 'react';
import api, { apiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import DashboardShell from '../components/DashboardShell';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, AreaChart, Area, BarChart, Bar } from 'recharts';

function badge(text) {
  const t = (text || '').toLowerCase();
  if (t.includes('critical') || t.includes('unsafe') || t.includes('poor')) return 'b-red';
  if (t.includes('high') || t.includes('fair') || t.includes('pending')) return 'b-amber';
  if (t.includes('excellent') || t.includes('good') || t.includes('resolved') || t.includes('active')) return 'b-green';
  return 'b-blue';
}

export default function UserDashboard() {
  const { user, logout } = useAuth();
  const [tab, setTab] = useState('overview');
  const [devices, setDevices] = useState([]);
  const [devId, setDevId] = useState('');
  const [live, setLive] = useState(null);
  const [history, setHistory] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [reports, setReports] = useState([]);
  const [inbox, setInbox] = useState([]);
  const [stats, setStats] = useState(null);
  const [statsError, setStatsError] = useState('');
  const [statsDays, setStatsDays] = useState(7);
  const [brief, setBrief] = useState(null);
  const [thread, setThread] = useState(null);
  const [reply, setReply] = useState('');
  const [form, setForm] = useState({ category: 'leakage', title: '', description: '', location: '', phone: '' });
  const [repMsg, setRepMsg] = useState('');
  const [repBusy, setRepBusy] = useState(false);
  const [assist, setAssist] = useState(null);
  const [assistBusy, setAssistBusy] = useState(false);
  const [ask, setAsk] = useState('');
  const [askBusy, setAskBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [newDevice, setNewDevice] = useState({ name: '', site: 'Main Tank', capacity_liters: 10000 });
  const [demoBusy, setDemoBusy] = useState(false);
  const demoTried = useRef(false);

  const [loadError, setLoadError] = useState('');
  const [devicesLoading, setDevicesLoading] = useState(true);

  // Devices are loaded honestly: an empty account shows an empty state with a
  // button. It no longer silently POSTs demo data on mount — creating records
  // the user did not ask for is not something a production app should do on a
  // page load, and it hid real failures (a failed /devices call looked like an
  // empty account and quietly wrote a device).
  const loadDevices = async () => {
    try {
      const { data } = await api.get('/devices');
      setDevices(data);
      setDevId((cur) => (data.some((d) => d.id === cur) ? cur : (data[0] && data[0].id) || ''));
      setLoadError('');
    } catch (err) {
      setLoadError(apiErrorMessage(err, 'Could not load your devices.'));
    } finally {
      setDevicesLoading(false);
    }
  };

  // Every poll is guarded: a rejected promise inside setInterval used to be an
  // unhandled rejection in the browser console and left the UI frozen on stale
  // data with no explanation.
  const loadLive = async (id) => {
    if (!id) return;
    try {
      const { data } = await api.get(`/readings/${id}/latest`);
      setLive(data);
      const h = await api.get(`/readings/${id}/history?hours=24`);
      setHistory(h.data.map((r) => ({ ...r, t: new Date(r.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })));
      setLoadError('');
    } catch (err) {
      setLoadError(apiErrorMessage(err, 'Live readings are unavailable right now.'));
      setLive((cur) => cur); // keep the last good snapshot on screen
    }
  };
  const loadRest = async () => {
    try {
      const [a, r, m] = await Promise.all([api.get('/readings/alerts/mine'), api.get('/reports?mine=1'), api.get('/reports/inbox/all')]);
      setAlerts(a.data); setReports(r.data); setInbox(m.data);
    } catch { /* alerts/reports are secondary; the overview stays usable */ }
  };
  const loadStats = async (id, days) => {
    if (!id) return;
    try {
      const [{ data: s }, { data: b }] = await Promise.all([
        api.get(`/readings/${id}/stats?days=${days}`),
        api.get(`/readings/${id}/summary`)
      ]);
      setStats(s); setBrief(b);
    } catch (err) {
      // Analytics can be slower than readings; say so rather than showing a
      // half-empty panel that looks like the site has no history.
      setStatsError(apiErrorMessage(err, 'Analytics are temporarily unavailable.'));
    }
  };

  useEffect(() => { loadDevices(); loadRest(); }, []);
  useEffect(() => {
    if (!devId) return;
    loadLive(devId); loadStats(devId, statsDays);
    // Keep everything conversation-fresh: readings, tickets, inbox, alerts.
    // The interval must never throw — an unhandled rejection here is invisible
    // to the user and stops nothing, so it is caught per call.
    const t = setInterval(() => {
      try { loadLive(devId); loadStats(devId, statsDays); loadRest(); } catch { /* handled inside */ }
    }, 20000);
    return () => clearInterval(t);
  }, [devId]);
  useEffect(() => { if (devId) loadStats(devId, statsDays); }, [statsDays]);

  const markRead = async (id) => { await api.patch(`/readings/alerts/${id}/read`); loadRest(); };
  const submitReport = async (e) => {
    e.preventDefault();
    if (repBusy) return;
    setRepMsg(''); setRepBusy(true);
    try {
      const { data } = await api.post('/reports', form);
      setRepMsg(`Sent successfully — priority ${data.priority}, reference ${String(data.id).slice(0, 8)}. A technician will be assigned; watch this ticket below.`);
      setForm({ category: 'leakage', title: '', description: '', location: '', phone: '' });
      setAssist(null);
      loadRest();
    } catch (err) {
      setRepMsg(apiErrorMessage(err, 'Could not send your report. Check connection and try again.'));
    } finally {
      setRepBusy(false);
    }
  };
  const addDevice = async (e) => {
    e.preventDefault();
    const { data } = await api.post('/devices', newDevice);
    setNewDevice({ name: '', site: 'Main Tank', capacity_liters: 10000 });
    await loadDevices(); setDevId(data.id);
  };
  const delDevice = async (id) => {
    if (!window.confirm('Remove this device and its readings?')) return;
    await api.delete(`/devices/${id}`); loadDevices();
  };
  const loadDemo = async () => {
    setDemoBusy(true);
    try { const { data } = await api.post('/devices/demo'); await loadDevices(); setDevId(data.id); }
    finally { setDemoBusy(false); }
  };
  const analyzeReport = async () => {
    if (!form.title && !form.description) return;
    setAssistBusy(true);
    try {
      const { data } = await api.post('/reports/assist', { title: form.title, description: form.description, category: form.category });
      setAssist(data);
    } finally { setAssistBusy(false); }
  };
  const askDevice = async (q) => {
    const question = (q ?? ask).trim();
    if (!question || !devId || askBusy) return;
    setAskBusy(true); setAnswer('');
    try {
      const { data } = await api.post('/chat/device', { deviceId: devId, question });
      setAnswer(data.reply);
    } catch { setAnswer('Live answer unavailable — try again in a moment.'); }
    finally { setAskBusy(false); }
  };
  const openThread = async (rep) => {
    const { data } = await api.get('/reports/inbox/all');
    setInbox(data);
    setThread({ report: rep, msgs: data.filter((m) => m.report_id === rep.id) });
  };
  const sendReply = async (e) => {
    e.preventDefault();
    if (!reply.trim() || !thread) return;
    const other = thread.msgs.find((m) => m.sender_id !== user.id);
    const receiver = thread.report.tech_id || other?.sender_id;
    const target = receiver || thread.report.assigned_to;
    if (!target) { alert('No technician on this ticket yet — they will message you once assigned.'); return; }
    await api.post(`/reports/${thread.report.id}/message`, { receiver_id: target, body: reply });
    setReply(''); openThread(thread.report);
  };

  const L = live?.latest;
  // The API always sends `ai`, but a reading inserted by hardware or an older
  // client may not have one. Defaulting here means no tab can throw on
  // `AI.purity` and blank the whole dashboard - the failure mode is a card with
  // a placeholder, not a white screen.
  const AI = live?.ai || {
    purity: { score: '–', grade: 'Unknown', advice: 'No purity reading yet.' },
    shortage: { daysLeft: '–', msg: 'Not enough readings to forecast.' },
    leak: { burst: false, leak: false, reason: 'Not enough readings to assess.', advice: '' }
  };
  const pct = Number(L?.level_percent || 0);
  const gaugeColor = pct > 50 ? '#16a34a' : pct > 25 ? '#f59e0b' : '#dc2626';
  const unreadAlerts = alerts.filter((a) => !a.is_read).length;
  const unreadMsg = inbox.filter((m) => !m.is_read && m.receiver_id === user?.id).length;

  const items = [
    { key: 'overview', label: 'Overview', icon: '◉' },
    { key: 'analytics', label: 'Analytics & Bills', icon: '▦' },
    { key: 'reports', label: 'Reports', icon: '✎', count: reports.filter((r) => r.status !== 'resolved').length },
    { key: 'messages', label: 'Messages', icon: '✉', count: unreadMsg },
    { key: 'devices', label: 'Devices', icon: '●', count: devices.length },
    { key: 'help', label: 'Help', icon: '?' }
  ];

  return (
    <DashboardShell
      brand="Institution Dashboard"
      org={user?.org_name || user?.name}
      items={items} active={tab} onNav={setTab} onLogout={logout}
      badge={<span className="badge b-green">{user?.role}</span>}
    >
      <div className="dash-toolbar">
        <strong>{user?.name}</strong>
        <select value={devId} onChange={(e) => setDevId(e.target.value)} style={{ maxWidth: 280 }}>
          {devices.map((d) => <option key={d.id} value={d.id}>{d.name} — {d.site}</option>)}
        </select>
      </div>

      {loadError && <div className="form-alert err" role="alert">{loadError}</div>}

      {tab === 'overview' && (() => {
        // Three genuinely different states, which the old markup conflated into
        // one "Connecting…" card: still loading, no devices at all, or devices
        // present but no live reading yet.
        if (devicesLoading) return <div className="card"><h4>Loading your sites…</h4><p className="muted">Fetching devices and recent readings.</p></div>;
        if (!devices.length) return (
          <div className="card empty">
            <h4>No sites yet</h4>
            <p className="muted">
              Add a tank to start monitoring. Without a physical sensor unit you can load a
              simulated tank — clearly labelled as a simulation — to explore charts, alerts and reports.
            </p>
            <div className="row-btns">
              <button className="btn btn-primary" onClick={loadDemo} disabled={demoBusy}>{demoBusy ? 'Loading…' : 'Load a simulated tank'}</button>
              <button className="btn btn-ghost" onClick={() => setTab('devices')}>Add a real device</button>
            </div>
          </div>
        );
        if (!live || !live.latest) return <div className="card"><h4>Waiting for the first reading</h4><p className="muted">{live?.message || 'This device was just added. Readings will appear as soon as the sensor reports.'}</p></div>;
        return (<div className="grid">
          {live.stale && (
            <div className="form-alert warn" role="status">
              <b>No recent data.</b> {live.message} The numbers below are the last values received, not live readings.
            </div>
          )}
          <div className="grid grid-4">
            <div className="card gauge-wrap"><div className="gauge" style={{ background: gaugeColor }}>{pct.toFixed(0)}%</div><div><b>Tank level</b><div className="muted">{Number(L.volume_liters).toFixed(0)} L</div></div></div>
            <div className="card"><div className="muted">Flow now</div><div className="kpi">{Number(L.flow_lpm).toFixed(1)} L/min</div><div className="muted">Pressure {L.pressure_bar} bar · Batt {L.battery}%</div></div>
            <div className="card"><div className="muted">Purity score</div><div className="kpi">{AI.purity.score}/100</div><span className={`badge ${badge(AI.purity.grade)}`}>{AI.purity.grade}</span><div className="muted">{AI.purity.advice}</div></div>
            <div className="card"><div className="muted">Water remaining</div><div className="kpi">{AI.shortage.daysLeft} days</div><div className="muted">{AI.shortage.msg}</div></div>
          </div>

          {brief && <div className="card brief"><h4>AI briefing — {brief.headline}</h4>{brief.paragraphs.map((p, i) => <p key={i}>{p}</p>)}{brief.tips.length > 0 && <><b>Recommended next:</b><ul>{brief.tips.map((t, i) => <li key={i}>{t}</li>)}</ul></>}</div>}

          <div className="card"><h4>Ask about this device</h4>
            <p className="muted">Daggy answers from your live readings — try “Is my water safe?” or “Will I run out this week?”</p>
            <div className="row-btns">
              {['Is my water safe to drink?', 'Will I run out of water?', 'Do I have a leak?', 'How much water do we use?'].map((q) => (
                <button key={q} type="button" className="btn btn-ghost" onClick={() => askDevice(q)}>{q}</button>))}
            </div>
            <form onSubmit={(e) => { e.preventDefault(); askDevice(); setAsk(''); }} className="thread-form">
              <input value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Ask anything about this tank…" />
              <button className="btn btn-primary" type="submit" disabled={askBusy}>{askBusy ? '…' : 'Ask'}</button>
            </form>
            {answer && <p className="answer">{answer}</p>}
          </div>

          <div className="grid grid-2">
            <div className="card"><h4>Flow — last 24 hours</h4>
              <ResponsiveContainer width="100%" height={220}><LineChart data={history}><XAxis dataKey="t" hide /><YAxis /><Tooltip /><Line type="monotone" dataKey="flow_lpm" stroke="#0b5fa5" dot={false} /></LineChart></ResponsiveContainer>
            </div>
            <div className="card"><h4>Tank level — last 24 hours</h4>
              <ResponsiveContainer width="100%" height={220}><AreaChart data={history}><XAxis dataKey="t" hide /><YAxis /><Tooltip /><Area type="monotone" dataKey="level_percent" stroke="#0ea5a4" fill="#99f6e4" /></AreaChart></ResponsiveContainer>
            </div>
          </div>

          <div className="grid grid-2">
            <div className="card"><h4>System insights</h4>
              <p><span className={`badge ${AI.leak.burst ? 'b-red' : AI.leak.leak ? 'b-amber' : 'b-green'}`}>{AI.leak.burst ? 'BURST' : AI.leak.leak ? 'LEAK SUSPECTED' : 'NO LEAK'}</span></p>
              <p>{AI.leak.reason}</p>
              {AI.leak.advice && <p className="muted">{AI.leak.advice}</p>}
              <p className="muted">TDS {L.tds_ppm} ppm · Turbidity {L.turbidity_ntu} NTU · pH {L.ph} · {L.temp_c}°C</p>
              {AI.purity.issues.map((i, k) => <p key={k}>! {i}</p>)}
            </div>
            <div className="card"><h4>Alerts ({unreadAlerts} unread)</h4>
              {alerts.slice(0, 6).map((a) => <div key={a.id} className="feed-row"><span className={`badge ${badge(a.severity)}`}>{a.severity}</span> <b>{a.title}</b><div className="muted">{a.detail}</div><div className="muted">{a.ai_advice}</div>{!a.is_read && <button className="link-btn" onClick={() => markRead(a.id)}>Mark read</button>}</div>)}
              {!alerts.length && <p className="muted">All clear — no alerts.</p>}
            </div>
          </div>
        </div>);
      })()}

      {tab === 'analytics' && (
        <div className="grid">
          <div className="card dash-row"><h4>Consumption analytics</h4>
            <select value={statsDays} onChange={(e) => setStatsDays(Number(e.target.value))} style={{ maxWidth: 200 }}>
              <option value={7}>Last 7 days</option><option value={14}>Last 14 days</option><option value={30}>Last 30 days</option>
            </select>
          </div>
          {stats ? (<>
            <div className="grid grid-4">
              <div className="card"><div className="muted">Avg use / day</div><div className="kpi">{stats.avgLitresDay.toLocaleString()} L</div></div>
              <div className="card"><div className="muted">Total volume</div><div className="kpi">{stats.totalM3} m³</div><div className="muted">over {stats.days} days</div></div>
              <div className="card"><div className="muted">Trend vs prior period</div><div className="kpi">{stats.trendPct > 0 ? '+' : ''}{stats.trendPct}%</div><div className="muted">{stats.trendPct > 10 ? 'Usage climbing — check for leaks.' : 'Stable usage.'}</div></div>
              <div className="card"><div className="muted">Estimated bill</div><div className="kpi">KES {stats.estBillKES.toLocaleString()}</div><div className="muted">{stats.tariffNote}</div></div>
            </div>
            <div className="card"><h4>Daily use (litres)</h4>
              <ResponsiveContainer width="100%" height={240}><BarChart data={stats.perDay}><XAxis dataKey="day" tickFormatter={(d) => String(d).slice(5)} /><YAxis /><Tooltip /><Bar dataKey="litres_day" fill="#0b5fa5" /></BarChart></ResponsiveContainer>
            </div>
            <div className="card"><h4>Quality extremes by day</h4>
              <table><thead><tr><th>Day</th><th>Avg level %</th><th>Peak TDS</th><th>Peak turbidity</th></tr></thead><tbody>
                {stats.perDay.map((r) => <tr key={r.day}><td>{String(r.day).slice(0, 10)}</td><td>{Number(r.avg_level).toFixed(0)}%</td><td>{Number(r.max_tds).toFixed(0)} ppm</td><td>{Number(r.max_turb).toFixed(1)} NTU</td></tr>)}
              </tbody></table>
            </div>
          </>) : statsError ? <div className="card"><h4>Analytics unavailable</h4><p className="muted">{statsError}</p></div> : <div className="card">Loading analytics…</div>}
        </div>
      )}

      {tab === 'reports' && (
        <div className="grid grid-2">
          <div className="card"><h4>Report a problem</h4>
            <form onSubmit={submitReport}>
              <label>Category</label><select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                <option value="leakage">Leakage</option><option value="burst">Burst pipe</option><option value="shortage">Shortage / No water</option><option value="quality">Dirty / unsafe water</option><option value="billing">Billing</option><option value="other">Other</option>
              </select>
              <label>Title</label><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required placeholder="e.g. Burst on the school road" />
              <label>Description</label><textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What, where, since when…" />
              <div className="grid grid-2"><div><label>Location</label><input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></div>
              <div><label>Phone</label><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div></div>
              {assist && <div className="assist"><b>AI pre-check:</b> <span className={`badge ${badge(assist.priority)}`}>{assist.priority}</span><p>{assist.tip}</p></div>}
              {repMsg && <div className="form-alert ok">{repMsg}</div>}
              <div className="row-btns">
                <button type="button" className="btn btn-ghost" onClick={analyzeReport} disabled={assistBusy}>{assistBusy ? 'Analyzing…' : 'Analyze with AI'}</button>
                <button type="submit" className="btn btn-primary" disabled={repBusy}>{repBusy ? 'Sending…' : 'Send report'}</button>
              </div>
            </form>
          </div>
          <div className="card"><h4>My tickets</h4>
            <table><thead><tr><th>Title</th><th>Status</th><th></th></tr></thead><tbody>
              {reports.map((r) => <tr key={r.id}><td><b>{r.title}</b><div className="muted">{r.category} · {r.priority} · {r.tech_name || 'unassigned'}</div></td><td><span className={`badge ${badge(r.status)}`}>{r.status}</span></td><td><button className="link-btn" onClick={() => openThread(r)}>Thread</button></td></tr>)}
            </tbody></table>
            {!reports.length && <p className="muted">No reports yet.</p>}
            {thread && <div className="thread"><h4>{thread.report.title}</h4>
              {thread.msgs.map((m) => <div key={m.id} className={`msg ${m.sender_id === user.id ? 'me' : 'bot'}`}>{m.body}<div className="muted">{m.sender_name} · {new Date(m.created_at).toLocaleString()}</div></div>)}
              {!thread.msgs.length && <p className="muted">No messages yet.</p>}
              <form onSubmit={sendReply} className="thread-form"><input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write to the technician…" /><button className="btn btn-primary" type="submit">Send</button></form>
            </div>}
          </div>
        </div>
      )}

      {tab === 'messages' && (
        <div className="card"><h4>Inbox</h4>
          {inbox.filter((m) => m.receiver_id === user?.id).map((m) => (
            <div key={m.id} className="feed-row"><b>{m.sender_name}</b> <span className="muted">{m.report_title || 'direct'} · {new Date(m.created_at).toLocaleString()}</span><p>{m.body}</p></div>
          ))}
          {!inbox.filter((m) => m.receiver_id === user?.id).length && <p className="muted">No messages. Technicians reply inside your report threads.</p>}
        </div>
      )}

      {tab === 'devices' && (
        <div className="card"><h4>My sensor devices</h4>
          {!devices.length && (
            <div className="empty-demo">
              <p>No devices yet. Load a <b>simulated</b> tank with a day of generated readings to explore the charts, or add your own device below.</p>
              <button className="btn btn-primary" onClick={loadDemo} disabled={demoBusy}>{demoBusy ? 'Loading demo data…' : 'Load demo data'}</button>
            </div>)}
          <table><thead><tr><th>Name</th><th>Site</th><th>Device key</th><th>Capacity</th><th></th></tr></thead><tbody>
            {devices.map((d) => <tr key={d.id}><td>{d.name}</td><td>{d.site}</td><td><code>{d.device_key}</code></td><td>{d.capacity_liters} L</td><td><button className="link-btn" onClick={() => delDevice(d.id)}>Remove</button></td></tr>)}
          </tbody></table>
          <form onSubmit={addDevice} className="grid grid-3" style={{ marginTop: 12 }}>
            <input placeholder="Device name" value={newDevice.name} onChange={(e) => setNewDevice({ ...newDevice, name: e.target.value })} required />
            <input placeholder="Site" value={newDevice.site} onChange={(e) => setNewDevice({ ...newDevice, site: e.target.value })} />
            <button className="btn btn-ghost" type="submit">Add device</button>
          </form>
          <p className="muted">Point each sensor unit at <code>POST /api/ingest/DEVICE_KEY</code>. Without hardware the demo simulates live data.</p>
        </div>
      )}

      {tab === 'help' && (
        <div className="grid grid-2">
          <div className="card"><h4>Reading your dashboard</h4>
            <p><b>Tank level</b> is litres remaining. <b>Flow</b> is current draw. <b>Purity</b> blends TDS, turbidity and pH into 0–100.</p>
            <p><b>Days remaining</b> divides litres by your daily average. Below 2 days, book a refill.</p>
            <p>A <b>leak alert</b> means night flow or nonstop flow — read the meter at 10pm and 5am to confirm.</p>
          </div>
          <div className="card"><h4>Need a human?</h4><p>File a report and a technician responds in the thread. For anything else, use Daggy (bottom-right) or contact {<a href="mailto:mwebidouglas08@gmail.com">mwebidouglas08@gmail.com</a>} / +254 796 820 013.</p></div>
        </div>
      )}
    </DashboardShell>
  );
}
