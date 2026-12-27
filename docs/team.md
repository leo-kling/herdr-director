# Team: choose who does the work

You want screens done by an agent that checks its work at small sizes, and reviews done by another one. The **Team** page lets you describe these teammates once. The lead, the agent you talk to, then gives each ticket to the one who fits.

You do not need a team. Without one, the lead starts numbered devs (**Dev #1**, **Dev #2**) and picks their agent from your settings.

## Start with a ready-made team

1. Open **Team** in the bar. In a narrow window, it is under **More**. An empty page offers three starts:
   - **Product trio**: Mia (Designer), Sam (Frontend) and Noa (Backend)
   - **Quality squad**: Ada (Tester), Kit (Reviewer) and Rio (Security)
   - **Solo helper**: Zoe (Full-stack)
2. Press **Create this team**, or **Add Zoe** for the last one.
3. Give the lead some work, as usual. It chooses who takes each ticket.

The page then shows the role of each teammate, the agent they run on and what they do now.

[![The Team page: the lead and the teammates, with their role and agent. A frontend ticket goes to Mia, who does the screens](screenshots/team.png)](https://leok.dev/director/media/team.mp4)

*A new ticket goes to the teammate who fits. [Watch the video](https://leok.dev/director/media/team.mp4), 9 seconds, no sound.*

Click a teammate to change anything: the name, the picture, the role or the way of working.

## Describe a teammate

Two fields matter most:

- **What to give them** is read by the lead when it chooses. "Screens, components, forms and accessibility."
- **How they work** is read by the teammate at the start of each ticket. "Check each screen at a narrow width."

Ten roles come with both texts already written: Frontend, Backend, Full-stack, Designer, Tester, Reviewer, Writer, Researcher, DevOps and Security. Pick one from **Roles** and edit it, or write your own.

**A role gives no permission and takes none away.** A Reviewer can still change files.

## Choose the agent it runs on

By default a teammate runs on **Any agent**: the one your settings would pick. Under **Runs on** you can choose up to 6, each with its model and effort.

With several, Director gives each task to the one with the most of your plan left. If you turned off **Spread load across providers** in Settings, it takes the first one that can run and has plan left. Only agents allowed in **Settings → Agents** can be used. See [Agents](choosing-agents.md).

## Decide how work is given

**How the lead assigns work**, at the top of the page, applies to the whole project:

| Choice | What happens |
| --- | --- |
| **Team only** | Every new dev is one of your teammates. If nobody can take a ticket, it waits |
| **Team and lead** (default) | A teammate who fits gets the ticket. If nobody does, the lead starts a numbered dev |
| **Lead decides** | The lead picks the agents itself, and your teammates wait |

Each teammate also has two switches:

- **Gets work**. Turn it off to keep them on the team without giving them anything.
- **Several tickets at once**. Off, they take one ticket at a time. On, the same teammate can run as several devs, within the project's limit.

You can also choose a teammate as the **Owner** of a [ticket](tickets.md).

## Good to know

- If you keep typing while you save, the form stays open. Save again to include the new words.
- If someone edits the same field, check the warning before you save again to keep your version. Each new conflict gets its own warning.
- The row and its tooltip show when a dev is starting, disconnected, out of quota or in error.
- **Remove…** takes a teammate off the team. Old tickets keep the name.
- The team belongs to one project. **Import** copies teammates from your other projects.
- The team is stored on your computer, outside the repository. Nobody who clones the project sees it.
- The lead has a row too. You can change its name and picture there. Its agent and model are in **Settings → Tech lead**.

## If something goes wrong

- **"Nobody can take a ticket now."** Every teammate is off, or none of their agents can run here. The message says which.
- **"Your team is waiting".** The page is set to **Lead decides**. Choose another way to assign work.
- **A teammate never gets work.** Make **What to give them** more precise, or name the teammate when you talk to the lead.

Next: [Agents](choosing-agents.md), to choose who leads, who codes and what they may do.
