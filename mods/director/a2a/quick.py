"""What code does before the lead wakes: one thought of a person is one conversation, a quiet time, help and status, and the marks of a ticket.

Nothing here reads a file or asks a service: director-a2a gives what it knows. What people wrote is data."""
from __future__ import annotations

import re

THOUGHT = 600  # seconds after which the next message of the same person starts something else
LONGEST = 60  # seconds that the first message of a conversation waits at most before the lead is told
AGAIN = 30  # seconds between two answers of code in a channel
LATE = 3600  # seconds after which nobody waits for one any more
ROWS, NAME = 5, 60  # requests in a status, characters of each
FIRST = 5  # messages of one thought that can be its request: the others wait for the first of them that is still there
CALLS = re.compile(r"(?<!\w)@\w|<@&")  # somebody is called by their name, or a role, or everyone
WORDS = {"help": ("help", "en"), "aide": ("help", "fr"), "status": ("status", "en"), "statut": ("status", "fr")}
SHORT, ENDS = 200, " .,:;!?/"  # characters of a message that can be one word for code
_name, _word = r"(?P<name>@.+?|<@&\d+>)", f"(?P<word>{'|'.join(WORDS)})"
CALLED, CALLS_LAST = re.compile(f"{_name}[{ENDS}]+{_word}[{ENDS}]*"), re.compile(f"{_word}[{ENDS}]+{_name}[{ENDS}]*")


# ---------------------------------------------------------------- one thought, one wake


def told_at(item: dict, quiet: int) -> int:
    """When the lead is told of what it has not seen: nothing came for `quiet` seconds, or LONGEST after the first message. 0: at once.

    Only the dates of the messages count, so a later message never takes back what was told."""
    seen = max(item["read"], item.get("seen", 0))
    fresh = [m for m in item["messages"] if m["n"] > seen]
    if not quiet or not fresh or fresh[0]["n"] > seen + 1:
        return 0
    most = fresh[0]["got"] + LONGEST
    at = min(fresh[0]["got"] + quiet, most)
    for message in fresh[1:]:
        if message["got"] >= at:
            break
        at = min(message["got"] + quiet, most)
    return at


def line(lines: dict, message: dict, at: int, edit: str, shared: bool) -> dict:
    """What this person was writing in the channel when this message goes on with it, {} when it starts something else. `lines` then ends with this message.

    ids: its first messages. item: the conversation that has it. theirs: another team was asked. ours: this bot alone was.
    In a shared channel the messages of bots count for nothing: each team would read those of its own bot in another way.
    Elsewhere, a message that calls somebody else is not for this bot."""
    channel, author = message["channel"], message["author"]
    was = lines.get(channel) or {}
    if was.get("edit") != edit:
        was = {}  # the channel started again since
    if was and int(message["id"]) <= int(was["id"]) or shared and author["bot"]:
        return {}
    goes_on = (bool(was) and not author["bot"] and was["by"] == author["id"] and 0 <= at - was["at"] <= THOUGHT
               and (not message["reply_to"] or bool(message.get("forward"))) and not message["others"]
               and (shared or message["ping"] or not CALLS.search(message["text"])))
    new = was if goes_on else {"by": author["id"], "ids": [], "item": "", "ours": message["ping"] and not message["others"], "theirs": shared and (message["others"] and not message["ping"] or message["follows"])}
    lines[channel] = {**new, "ids": [*new["ids"], message["id"]][:FIRST], "id": message["id"], "at": at, "edit": edit}
    return was if goes_on else {}


# ---------------------------------------------------------------- help and status


def word(message: dict, names: list) -> str:
    """The word, when a person wrote only the name of a bot and one of WORDS. "" for any other message. names: of the bots that it mentions, as its text shows them."""
    text = " ".join(message["text"].split()).casefold()
    if (message["author"]["bot"] or message["reply_to"] or message["files"] or message.get("forward") or not (message["ping"] or message["others"])
            or len(text) > SHORT or not (said := CALLED.fullmatch(text) or CALLS_LAST.fullmatch(text))):
        return ""
    called = said["name"].strip(ENDS)
    return said["word"] if called.startswith("<@&") or called[1:] in {" ".join(n.split()).casefold().strip(ENDS) for n in names if n} else ""


HELP = {
    "en": ("Ask a question about this project: write @{bot} and your question. An agent of the team reads it and answers here.",
           "Write your request in this channel. One free team takes it, and answers in a thread.",
           "You can also ask for a change. The team makes a ticket of it.", "The team only answers you here. It changes nothing in the project for you.",
           "@{bot} status shows the last requests. Never write a password or a key here."),
    "fr": ("Posez une question sur ce projet : écrivez @{bot} et votre question. Un agent de l’équipe la lit et répond ici.",
           "Écrivez votre demande dans ce salon. Une équipe libre la prend, et répond dans un fil.",
           "Vous pouvez aussi demander un changement. L’équipe en fait un ticket.", "L’équipe vous répond seulement ici. Elle ne change rien au projet pour vous.",
           "@{bot} statut montre les dernières demandes. N’écrivez jamais un mot de passe ou une clé ici."),
}
SAID = {
    "en": {"online": "The team is online.", "away": "The team is away: an answer can take longer.", "last": "The last requests here:", "none": "No request here yet.",
           "hidden": "not shown", "empty": "no text", "waiting": "waiting", "answered": "answered", "read": "read, no answer needed", "doing": "being done",
           "review": "to be reviewed", "done": "done", "closed": "closed without an answer"},
    "fr": {"online": "L’équipe est en ligne.", "away": "L’équipe est absente : une réponse peut prendre plus de temps.", "last": "Les dernières demandes ici :",
           "none": "Aucune demande ici pour le moment.", "hidden": "non affiché", "empty": "sans texte", "waiting": "en attente", "answered": "répondu",
           "read": "lu, sans réponse nécessaire", "doing": "en cours", "review": "à relire", "done": "fait", "closed": "fermé sans réponse"},
}


def help_text(language: str, bot: str, *, shared: bool, work: bool) -> str:
    alone, free, change, only, more = HELP[language]
    return "\n".join((free if shared else alone, change if work else only, more)).replace("{bot}", bot)


def status_text(language: str, online: bool, rows: list, *, names: bool = True) -> str:
    """rows: (state, the person's own words, link). names: False when their words cannot leave."""
    said = SAID[language]
    lines = [f"- {said[state]} · {(name or said['empty']) if names else said['hidden']}{f' · {url}' if url else ''}" for state, name, url in rows]
    return "\n".join((said["online" if online else "away"], said["last" if rows else "none"], *lines))


def state_of(item: dict, jobs: dict) -> str:
    """One word for the person who asked. An open ticket goes first: its work is not over, whatever was said since."""
    tickets = [jobs[t]["status"] for t in item["tickets"] if t in jobs]
    if going := [s for s in tickets if s not in ("done", "canceled")]:
        return "review" if set(going) == {"review"} else "doing"
    if item["state"] in ("new", "draft"):
        return "waiting"
    if "done" in tickets:
        return "done"
    if item["answered"] < item["messages"][-1]["n"]:
        return "closed"
    return "answered" if item["sent"] else "read"


# ---------------------------------------------------------------- the marks of a ticket


def marked(item: dict, jobs: dict) -> dict:
    """{message id: "work" while a ticket made from it is open, "done" once one is done, "" when all were canceled}"""
    found: dict = {}
    for ident in item["tickets"]:
        if ident in jobs and jobs[ident]["message"]:
            found.setdefault(jobs[ident]["message"], set()).add(jobs[ident]["status"])
    return {message: "work" if states - {"done", "canceled"} else "done" if "done" in states else "" for message, states in found.items()}


def progress(item: dict, now: dict) -> None:
    """Queue what changes on each message. The bot only ever takes back its own marks."""
    was, numbers = item.get("work", {}), {m["id"]: m["n"] for m in item["messages"]}
    for message in {**was, **now}:
        old, new = was.get(message, ""), now.get(message, "")
        if old == new:
            continue
        item["marks"] = [m for m in item["marks"] if m["id"] != message or m["mark"] == "seen"]
        checked = numbers.get(message, 0) <= item["answered"]
        if old == "work":
            item["marks"].append({"id": message, "mark": "work", "tries": 0, "off": True})
        if new == "work":
            if checked or old == "done":
                item["marks"].append({"id": message, "mark": "done", "tries": 0, "off": True})
            item["marks"].append({"id": message, "mark": "work", "tries": 0})
        elif new == "done" or old == "work" and checked:
            item["marks"].append({"id": message, "mark": "done", "tries": 0})
    if now or was:
        item["work"] = {message: state for message, state in now.items() if state}
