import "server-only";
import type { Business, Priority, Task } from "./types";
import { getBusinesses } from "./businesses";
import { createTask, listTasks } from "./tasks";

/** Tools Command Center offers to Claude over MCP: list projects, list open tasks, add a task. */

export const TOOLS = [
  {
    name: "list_projects",
    title: "List Command Center projects",
    description:
      "List the projects (businesses) in Scott's Command Center, with each one's launches (named milestones such as 'Launch pad') and how many open tasks it has. Call this first if you are unsure which project a task belongs to.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_tasks",
    title: "List open tasks in a project",
    description: "List the open (not done) tasks in one Command Center project. Project names are matched loosely, e.g. 'ask away' finds Askaway.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name or id, e.g. 'Ask Away', 'Sitcom', 'Paint & Co'." },
        include_done: { type: "boolean", description: "Also include finished tasks. Default false." },
      },
      required: ["project"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "add_task",
    title: "Add a task to a project",
    description:
      "Add a task to a project in Scott's Command Center, e.g. 'add this to the Ask Away project'. Project names are matched loosely; a launch name (like 'Launch pad') also works and files the task under that launch.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project (business) name or id, or a launch name." },
        title: { type: "string", description: "Short task title." },
        notes: { type: "string", description: "Optional details." },
        due_date: { type: "string", description: "Optional due date, YYYY-MM-DD." },
        planned_for: { type: "string", description: "Optional day to plan it on in the Today view, YYYY-MM-DD." },
        priority: { type: "string", enum: ["low", "medium", "high"], description: "Default medium." },
        launch: { type: "string", description: "Optional launch/milestone name inside the project." },
        stage: { type: "string", description: "Optional launch stage, e.g. 'Start now', 'Build'." },
      },
      required: ["project", "title"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
];

export class ToolError extends Error {}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/\b(the|project|business|board|co|company|inc|llc)\b/g, "")
    .replace(/[^a-z0-9]/g, "");

function lev(a: string, b: string) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}

interface Match {
  business: Business;
  launch?: string;
}

async function resolveProject(query: string): Promise<Match> {
  const list = await getBusinesses();
  const q = norm(query);
  const names = () => list.map((b) => b.name).join(", ");
  if (!q) throw new ToolError(`Say which project. Projects: ${names()}.`);

  const byId = list.find((b) => b.id.toLowerCase() === query.trim().toLowerCase());
  if (byId) return { business: byId };
  const exact = list.filter((b) => norm(b.name) === q || norm(b.id) === q);
  if (exact.length === 1) return { business: exact[0] };

  // A launch name ("Launch pad") points at the business that owns it.
  const tasks = await listTasks();
  const launches = new Map<string, Set<string>>();
  for (const t of tasks) if (t.launch) (launches.get(t.launch) ?? launches.set(t.launch, new Set()).get(t.launch)!).add(t.businessId);
  for (const [name, owners] of launches) {
    if (norm(name) === q && owners.size === 1) {
      const business = list.find((b) => owners.has(b.id));
      if (business) return { business, launch: name };
    }
  }

  const partial = list.filter((b) => norm(b.name).startsWith(q) || q.startsWith(norm(b.name)) || norm(b.name).includes(q));
  if (partial.length === 1) return { business: partial[0] };

  const scored = list.map((b) => ({ b, d: lev(norm(b.name), q) })).sort((x, y) => x.d - y.d);
  if (scored[0] && scored[0].d <= Math.max(1, Math.floor(q.length / 4)) && (!scored[1] || scored[1].d > scored[0].d)) return { business: scored[0].b };

  const pool = partial.length > 1 ? partial : list;
  throw new ToolError(`No single project matches "${query}". Projects: ${pool.map((b) => b.name).join(", ")}.`);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function day(v: unknown, field: string) {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !DAY.test(v) || Number.isNaN(Date.parse(v))) throw new ToolError(`${field} must be a date like 2026-12-20.`);
  return v;
}
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

function brief(t: Task) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    ...(t.dueDate ? { due_date: t.dueDate } : {}),
    ...(t.plannedFor ? { planned_for: t.plannedFor } : {}),
    ...(t.launch ? { launch: t.launch } : {}),
    ...(t.stage ? { stage: t.stage } : {}),
    ...(t.notes ? { notes: t.notes.slice(0, 300) } : {}),
  };
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "list_projects") {
    const [list, tasks] = await Promise.all([getBusinesses(), listTasks()]);
    return {
      projects: list.map((b) => {
        const mine = tasks.filter((t) => t.businessId === b.id);
        return {
          id: b.id,
          name: b.name,
          ...(b.type ? { type: b.type } : {}),
          open_tasks: mine.filter((t) => t.status !== "done").length,
          launches: [...new Set(mine.map((t) => t.launch).filter(Boolean))],
        };
      }),
    };
  }

  if (name === "list_tasks") {
    const { business } = await resolveProject(String(args.project ?? ""));
    const tasks = (await listTasks({ businessId: business.id })).filter((t) => args.include_done === true || t.status !== "done");
    return { project: business.name, tasks: tasks.slice(-200).map(brief) };
  }

  if (name === "add_task") {
    const title = str(args.title, 300);
    if (!title) throw new ToolError("A task needs a title.");
    const match = await resolveProject(String(args.project ?? ""));
    const priority = (["low", "medium", "high"] as Priority[]).includes(args.priority as Priority) ? (args.priority as Priority) : "medium";
    const fields = {
      title,
      businessId: match.business.id,
      priority,
      notes: str(args.notes, 5000),
      dueDate: day(args.due_date, "due_date"),
      plannedFor: day(args.planned_for, "planned_for"),
      launch: str(args.launch, 120) ?? match.launch,
      stage: str(args.stage, 60),
    };
    // Leave empty fields out of the stored document.
    const task = await createTask(Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as typeof fields);
    return { added: true, project: match.business.name, task: brief(task) };
  }

  throw new ToolError(`Unknown tool: ${name}`);
}
