// The power button of Herdr's left sidebar. layout.py writes a copy of this file beside a copy of that sidebar, so a change here
// marks the copies out of date. It only opens the dialog: what the button does is in power.js.
import { svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { openOverlay } from "herdr";

export const openPower = () => openOverlay({ mod: "director", kind: "dialog", frame: "none", width: 480, props: { part: "power" } });
// Same size, colors and hover as the buttons of the sidebar beside it.
export const powerButton = t => h_flex().id("director-power").size(26).flex_none().items_center().justify_center().rounded(7)
  .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip("Quit Herdr")
  .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(openPower)
  .child(svg("mods/director/brand/power.svg").size(15).flex_none());
