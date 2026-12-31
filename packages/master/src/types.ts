// ─────────────────────────────────────────────────────────────────────────────
// Master Runner v2 — Shared types
// Kịch bản = YAML tuần tự các step, mỗi step chạy trên 1 tool, data truyền qua
// context chung (vars + steps.<id>.<output>).
// ─────────────────────────────────────────────────────────────────────────────

/** Tool chạy qua sub-runner HTTP server */
export type ServerToolId = 'api' | 'web' | 'database' | 'mobile';
/** Tool chạy trực tiếp trong master */
export type BuiltinToolId = 'shell' | 'http' | 'wait' | 'set';
export type ToolId = ServerToolId | BuiltinToolId;

export const SERVER_TOOLS: ServerToolId[] = ['api', 'web', 'database', 'mobile'];
export const ALL_TOOLS: ToolId[] = ['api', 'web', 'database', 'mobile', 'shell', 'http', 'wait', 'set'];

export type StepStatus = 'pending' | 'running' | 'pass' | 'fail' | 'skip' | 'disabled' | 'cancelled';
export type RunState   = 'queued' | 'running' | 'pass' | 'fail' | 'cancelled';

// ── Scenario schema (YAML) ────────────────────────────────────────────────────

/** Rule trích xuất output sau khi step chạy xong */
export interface OutputRule {
  /** log (mặc định) | response (api) | rows (database) | json (shell stdout) | body | status | header (http) */
  from?: 'log' | 'response' | 'rows' | 'json' | 'body' | 'status' | 'header';
  /** from=log: regex, lấy group (mặc định 1, nếu không có group thì cả match) */
  regex?: string;
  group?: number;
  /** Lấy match cuối thay vì match đầu */
  last?: boolean;
  /** from=response: tên/đường dẫn request (contains, không phân biệt hoa thường) */
  request?: string;
  /** from=rows: jestId/path script (contains) */
  script?: string;
  /** from=rows: index statement trong script; mặc định statement cuối có rows */
  stmt?: number;
  /** from=rows: index row (mặc định 0) */
  row?: number;
  /** from=rows: tên cột (không phân biệt hoa thường) */
  column?: string;
  /** from=response|json|body: đường dẫn kiểu a.b[0].c */
  path?: string;
  /** from=header: tên header */
  name?: string;
  /** Không lấy được thì step FAIL (mặc định true) */
  required?: boolean;
  /** Giá trị mặc định nếu không lấy được */
  default?: unknown;
}

export interface StepDef {
  id: string;
  name?: string;
  tool: ToolId;
  /** Named owner-local callback; supported only by owner-registered provider APIs. */
  provider?: string;
  enabled?: boolean;
  /** Biểu thức điều kiện, VD: "${vars.env} == 'dev'" */
  when?: string;
  /** Tham số cho tool (đã resolve template trước khi chạy) */
  with?: Record<string, unknown>;
  /** Output → đẩy vào steps.<id>.<name> và vars.<name> */
  outputs?: Record<string, string | OutputRule>;
  continueOnError?: boolean;
  retry?: { count?: number; delaySec?: number } | number;
  /** Timeout (giây) */
  timeout?: number;
  description?: string;
}

export interface WebhookConfig {
  url: string;
  enabled?: boolean;
  onSuccess?: boolean;
  onFailure?: boolean;
}

export interface Scenario {
  name: string;
  description?: string;
  /** Bật/tắt tool cho riêng kịch bản (override cấu hình chung) */
  tools?: Partial<Record<ToolId, boolean>>;
  /** Biến khởi tạo */
  vars?: Record<string, unknown>;
  steps: StepDef[];
  webhook?: WebhookConfig;
  /** Dừng toàn bộ khi 1 step fail (mặc định true) */
  stopOnFailure?: boolean;
  /** Thẻ môi trường (lọc trên dashboard) — `env: [dev, uat]` */
  env?: string[] | string;
  /** false = kịch bản tạm tắt (không chạy theo lịch, chặn Run trên UI) */
  active?: boolean;
  /** Người maintain kịch bản — `owner: a.b` hoặc `owner: [a.b, c.d]` */
  owner?: string[] | string;
}

// ── Tool config (tools.json — trạng thái bật/tắt chung) ──────────────────────

export interface ToolSetting {
  enabled: boolean;
  /** Tự khởi động server khi kịch bản cần mà server chưa chạy */
  autoStart?: boolean;
}

export type ToolSettings = Record<ToolId, ToolSetting>;

export interface ToolInfo {
  id: ToolId;
  label: string;
  kind: 'server' | 'builtin';
  port?: number;
  enabled: boolean;
  autoStart?: boolean;
  alive?: boolean;
  managed?: boolean;
  pid?: number | null;
}

// ── Plan (static analysis trước khi chạy) ─────────────────────────────────────

export interface PlanStep {
  id: string;
  name: string;
  tool: ToolId;
  index: number;
  /** enabled = sẽ chạy (trừ khi when/thiếu input) */
  enabled: boolean;
  disabledReason?: string;
  when?: string;
  outputs: string[];
  /** Tham chiếu data: { key: "vars.sampleId", from: "<stepId>" | "init" | "env" | "?" } */
  inputs: Array<{ ref: string; from: string }>;
}

export interface ToolResolution {
  id: ToolId;
  enabled: boolean;
  source: 'global' | 'scenario' | 'run';
  used: boolean;
}

export interface Plan {
  scenarioName: string;
  steps: PlanStep[];
  tools: ToolResolution[];
  /** Cạnh data: producer step → consumer step */
  dataEdges: Array<{ from: string; to: string; key: string }>;
  warnings: string[];
  errors: string[];
}

// ── Run state ─────────────────────────────────────────────────────────────────

export interface DataEvent {
  ts: string;
  stepId: string | null;
  key: string;
  value: unknown;
  /** set = ghi vào context, use = step đọc giá trị, miss = thiếu giá trị */
  kind: 'init' | 'set' | 'use' | 'miss';
  note?: string;
}

export interface StepResult {
  id: string;
  name: string;
  tool: ToolId;
  status: StepStatus;
  reason?: string;
  attempt: number;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  /** Tham số đã resolve gửi cho tool */
  resolvedWith?: Record<string, unknown>;
  outputs: Record<string, unknown>;
  subRunId?: string;
  reportUrl?: string;
  summary?: string;
  lines: string[];
}

export interface RunRecord {
  id: string;
  scenarioName: string;
  scenarioFile?: string;
  state: RunState;
  startedAt: string;
  endedAt?: string;
  trigger: 'ui' | 'schedule' | 'cli' | 'api';
  plan: Plan;
  steps: StepResult[];
  context: { vars: Record<string, unknown>; steps: Record<string, Record<string, unknown>> };
  data: DataEvent[];
  /** Log cấp run (chuẩn bị server, kết quả từng step) */
  log: string[];
  webhook?: { sent: boolean; error?: string };
  /** Local Allure report route for completed runs with sanitized results. */
  allureReportPath?: string;
  /** Thời điểm vào hàng đợi (khi vượt số run song song) */
  queuedAt?: string;
  /** Immutable identity of the execution request, never runtime input values. */
  provenance?: { engine: 'native' | 'providers'; scenarioSha256: string; selectedSteps: string[]; reviewed: boolean };
  /** Tuỳ chọn của lần chạy — dùng để "Chạy lại" đúng cấu hình */
  options?: { toolOverrides?: Partial<Record<ToolId, boolean>>; vars?: Record<string, unknown>; only?: string[] };
}

export type RunEvent =
  | { type: 'snapshot'; run: RunRecord }
  | { type: 'step-start'; stepId: string; step: StepResult }
  | { type: 'step-log'; stepId: string; line: string }
  | { type: 'step-done'; stepId: string; step: StepResult }
  | { type: 'data'; event: DataEvent }
  | { type: 'run-log'; line: string }
  | { type: 'run-done'; run: RunRecord }
  | { type: 'heartbeat' };

export interface ScheduledJob {
  id: string;
  scenario: string;
  /** cron 5 trường, giờ Asia/Ho_Chi_Minh */
  expression: string;
  label?: string;
  enabled: boolean;
  createdAt: string;
  lastRunAt?: string;
  lastRunId?: string;
  lastRunState?: RunState;
}
