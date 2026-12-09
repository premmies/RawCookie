import { correlateAction } from './live-core.js';
import { cookieVersionKey, cookieVersionLabel } from './cookie-versions.js';

export const GRAPH_LIMIT = 60;

export function buildMap(capture, host = '', expandedGroups = new Set()) {
  const allRequests = (capture?.requests ?? []).filter(request => !host || request.endpoint.host === host);
  const requests = allRequests.slice(-GRAPH_LIMIT);
  const columns = [new Map(), new Map(), new Map()];
  const edges = new Map();
  const correlations = new Map(requests.map(request => [request.id, correlateAction(request, capture.actions).action]));
  const groupId = action => action ? `action-group:${action.id}` : 'background-group';
  const counts = new Map();
  for (const request of requests) {
    const id = groupId(correlations.get(request.id));
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const addNode = (column, id, title, subtitle, request, data) => {
    const nodes = columns[column];
    if (!nodes.has(id)) nodes.set(id, { id, column, title, subtitle, requests: [], data });
    const node = nodes.get(id);
    if (!node.requests.some(item => item.id === request.id)) node.requests.push(request);
    return id;
  };
  const addEdge = (from, to, kind, request) => {
    const id = JSON.stringify([from, to, kind]);
    if (!edges.has(id)) edges.set(id, { from, to, kind, requests: new Set() });
    edges.get(id).requests.add(request.id);
  };
  for (const request of requests) {
    const action = correlations.get(request.id);
    const gid = groupId(action);
    const grouped = counts.get(gid) > 2;
    const expanded = expandedGroups.has(gid);
    const endpoint = request.endpoint;
    if (grouped) addNode(1, gid, action ? 'Requests' : 'Background requests',
      action?.label ?? 'No recent action matched in the originating tab and frame.', request, { requestGroup: true, expanded });
    const eid = grouped && !expanded ? gid
      : addNode(1, JSON.stringify(['endpoint', gid, request.method, endpoint.url]), `${request.method} ${endpoint.path}`,
        endpoint.host, request, { ...endpoint, parentGroup: grouped ? gid : null, background: !action });
    if (action) {
      const aid = addNode(0, action.id, action.label, new Date(action.time).toLocaleTimeString(), request, action);
      addEdge(aid, eid, 'estimate', request);
    }
    for (const cookie of request.cookies) {
      const cid = addNode(2, `cookie:${cookieVersionKey(cookie)}`, `${cookie.name} · ${cookieVersionLabel(cookie)}`,
        `${cookie.starred ? '★ · ' : ''}${cookie.label}`, request, cookie);
      addEdge(eid, cid, cookie.direction, request);
    }
  }
  const grouped = columns.map(nodes => [...nodes.values()]);
  grouped[2].sort((a, b) => a.data.name.localeCompare(b.data.name)
    || a.data.domain.localeCompare(b.data.domain) || (a.data.path ?? '').localeCompare(b.data.path ?? '')
    || (a.data.valueVersion ?? Infinity) - (b.data.valueVersion ?? Infinity));
  return { columns: grouped, edges: [...edges.values()], requests, total: allRequests.length };
}
