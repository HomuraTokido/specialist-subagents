// R-6: the tools a Lead seat sees on this service's MCP server, the ones it dispatches and checks
// with. The host's MCP surface and its grant check must agree on blocking waits.
export const LEAD_TOOLS = ['seat_start', 'task_wait', 'task_result', 'seat_show', 'seat_list', 'seat_verdict', 'role_list', 'dispatch_guide'];
export const availableWithoutTaskWait = (name) => name !== 'task_wait';
