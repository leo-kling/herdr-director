// The agent that the lead proposes, in the bar of its project. The user opens the Add page or says no: nothing opens or is added by itself.
// director-agents writes the file and decides what can be proposed. See CONTRACT.md, "ACP agents".
import { appHome, exec, readTextFile } from "herdr";
import { redraw, settingsDir, toolPath } from "./common.js";

const LASTS_MS = 86400000;
const stamp = ({ id, at }) => `${id} ${at}`;

// From the bar's timer. A proposal also ends when its agent is added: director-agents then takes it out of the file.
export async function readProposal(view) {
  let found = null;
  try {
    const said = JSON.parse(await readTextFile(`${settingsDir()}/acp/proposals.json`)).projects[view.project];
    if ([said.id, said.name, said.why].every(text => typeof text === "string" && text) && Date.now() - Date.parse(said.at) < LASTS_MS
        && stamp(said) !== view.refusedProposal) found = said;
  } catch {} // absent until a lead proposes one
  if (JSON.stringify(found) === JSON.stringify(view.proposal ?? null)) return;
  view.proposal = found;
  redraw();
}

function refuse(view, cx) {
  const { id, name } = view.proposal;
  view.refusedProposal = stamp(view.proposal); // the file still has it for a moment
  view.proposal = null;
  cx.spawn(async cx => {
    const r = await exec("env", [`HERDR_APP_HOME=${appHome()}`, "python3", toolPath("director-agents"), "propose", id, "--decline"], { timeout: 15000 }).catch(() => null);
    if (r?.code === 0) return;
    view.refusedProposal = null;
    view.notice = `Your answer about ${name} could not be saved. Try again.`;
    cx.notify();
  });
}

// For the bar: { id, label, … } as its other notices, or null.
export function proposalNotice(view) {
  const { id, name, why } = view.proposal || {};
  return id ? { id: "proposal", label: `Your lead proposes ${name}`, short: "Add agent?", icon: "invite", calm: true, detail: `Your lead says: “${why}”`,
    actions: [["proposal-see", "See it", () => view.openSettings("agents", null, id)], ["proposal-no", "No thanks", cx => refuse(view, cx)]] } : null;
}
