"""What code does before the lead wakes: one thought of a person is one conversation, a quiet time, help and status, and the marks of a ticket.

Nothing here reads a file or asks a service: director-a2a gives what it knows. What people wrote is data."""
from __future__ import annotations

import re
from zlib import crc32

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
    "en": {"online": "The team is online.", "busy": "The team is busy.", "very_busy": "The team is very busy.", "away": "The team is away: an answer can take longer.", "last": "The last requests here:", "none": "No request here yet.",
           "hidden": "not shown", "empty": "no text", "waiting": "waiting", "answered": "answered", "read": "read, no answer needed", "doing": "being done",
           "review": "to be reviewed", "done": "done", "closed": "closed without an answer"},
    "fr": {"online": "L’équipe est en ligne.", "busy": "L’équipe est occupée.", "very_busy": "L’équipe est très occupée.", "away": "L’équipe est absente : une réponse peut prendre plus de temps.", "last": "Les dernières demandes ici :",
           "none": "Aucune demande ici pour le moment.", "hidden": "non affiché", "empty": "sans texte", "waiting": "en attente", "answered": "répondu",
           "read": "lu, sans réponse nécessaire", "doing": "en cours", "review": "à relire", "done": "fait", "closed": "fermé sans réponse"},
}


def help_text(language: str, bot: str, *, shared: bool, work: bool) -> str:
    alone, free, change, only, more = HELP[language]
    return "\n".join((free if shared else alone, change if work else only, more)).replace("{bot}", bot)


def status_text(language: str, online: bool, rows: list, *, names: bool = True, level: str = "free") -> str:
    """rows: (state, the person's own words, link). names: False when their words cannot leave."""
    said = SAID[language]
    lines = [f"- {said[state]} · {(name or said['empty']) if names else said['hidden']}{f' · {url}' if url else ''}" for state, name, url in rows]
    state = "away" if not online else "online" if level == "free" else level
    return "\n".join((said[state], said["last" if rows else "none"], *lines))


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


# ---------------------------------------------------------------- notices on Discord

NOTICE_WAIT, NOTICE_WINDOW, NOTICE_LIMIT, REMINDER = 60, 600, 3, 1800
NOTICES = {
    "en": {
        "busy": ("Got it. The team is busy. We’ll get back to you here.",
                 "We have your request. The team is busy, but we’ll reply here.",
                 "Thanks for asking. The team is busy. We’ll answer here."),
        "very_busy": ("Got it. The team is very busy. We’ll get back to you here.",
                      "We have your request. The team is very busy, but we’ll reply here.",
                      "Thanks for asking. The team is very busy. We’ll answer here."),
        "ticket": ("We made a ticket for this. We’ll tell you here when it’s done.",
                   "We opened a ticket for your request. We’ll let you know here when it’s done."),
        "reminder": ("We still have your request. We’ll reply here.", "Your request is still on our list. We’ll get back to you here."),
        "ahead": (" There are {n} requests ahead of yours.", " We have {n} other requests ahead of yours."),
    },
    "fr": {
        "busy": ("Bien reçu. L’équipe est occupée. On vous répondra ici.",
                 "On a votre demande. L’équipe est occupée, mais on vous répondra ici.",
                 "Merci pour votre message. L’équipe est occupée. On vous répondra ici."),
        "very_busy": ("Bien reçu. L’équipe est très occupée. On vous répondra ici.",
                      "On a votre demande. L’équipe est très occupée, mais on vous répondra ici.",
                      "Merci pour votre message. L’équipe est très occupée. On vous répondra ici."),
        "ticket": ("On a créé un ticket. On vous dira ici quand ce sera fait.",
                   "On a ouvert un ticket pour votre demande. On vous préviendra ici quand ce sera fait."),
        "reminder": ("On n’a pas oublié votre demande. On vous répondra ici.", "Votre demande est toujours sur notre liste. On vous répondra ici."),
        "ahead": (" Il y a {n} demandes avant la vôtre.", " On a {n} autres demandes avant la vôtre."),
    },
}
FRENCH = re.compile(r"\b(bonjour|salut|merci|svp|vous|peux|peut|pouvez|pourriez|comment|pourquoi|quel(le)?s?|quand|où|est|ça|je|nous|un[e]?|les|le|la|des|du|mon|ma|mes|avec|pour|aide|corriger|ajouter)\b|[àâçéèêëîôùûœ]")
ONLY_THANKS = re.compile(r"(?:(?:ok(?:ay)?|merci(?: beaucoup| à (?:toi|vous)| bien| encore)?|thank(?:s| you)(?: again| a lot| so much| very much)?|fyi|pour info|thx|ty|great|perfect|cool|awesome|got it|all good|done|fixed|resolved|never mind|nevermind|parfait|super|compris|ça marche|résolu|c est bon|bien reçu|bravo) ?)+")
NO_REPLY = re.compile(r"\b(no (?:need to (?:reply|respond|answer)|(?:reply|response|answer) (?:needed|required|necessary))|do not reply|don t reply|fyi only|pas besoin de (?:répondre|réponse)|sans réponse attendue|ne (?:pas répondre|répondez pas)|pour info seulement)\b")


def request_language(message: dict) -> str:
    """Ignore mentions and punctuation. Empty means we have no reason to write."""
    if message["author"]["bot"]:
        return ""
    text = message["text"].casefold()
    for bot in message.get("bots", []):
        if bot:
            text = text.replace("@" + bot.casefold(), " ")
    text = re.sub(r"@[^\s,!?]+|<a?:\w+:\d+>", " ", text)
    words = " ".join(re.findall(r"[^\W_]+", text))
    if NO_REPLY.search(words) or (not message["files"] and not message.get("forward") and (not words or ONLY_THANKS.fullmatch(words))):
        return ""
    return "fr" if FRENCH.search(words) else "en"


def notice_text(kind: str, language: str, ident: str, ahead: int) -> str:
    # Discord ids often end in the same bits. Mix the whole id, including the time.
    choice = crc32(ident.encode())

    def pick(key):
        choices = NOTICES[language][key]
        return choices[choice % len(choices)]
    return pick(kind) + (pick("ahead").format(n=ahead) if kind == "very_busy" and ahead > 1 else "")


NOTICE_WORDS = {line for table in NOTICES.values() for kind, choices in table.items() if kind != "ahead" for line in choices}
NOTICE_SUFFIX = re.compile("(?:" + "|".join(re.escape(line).replace(re.escape("{n}"), r"[0-9]+") for table in NOTICES.values() for line in table["ahead"]) + ")$")


def is_notice(text: str) -> bool:
    """Recognize the same fixed words in a shared thread, also from another team."""
    return NOTICE_SUFFIX.sub("", text) in NOTICE_WORDS


def requests(item: dict, bot: str):
    """The first unanswered request per person, and the message a ticket came from if different."""
    people = {}
    for message in sorted(item["messages"], key=lambda m: int(m["id"])):
        if message["n"] <= item["answered"] or message.get("notice_bot") != bot:
            continue
        author = message["author"]["id"]
        if author in people and not message.get("ticket"):
            continue
        if language := message.get("notice_language"):
            first = people.setdefault(author, [message, language, None])
            if message.get("ticket") and not first[2]:
                first[2] = (message, language)
    return people.values()


def notice_room(conn: dict, item: dict, author: str, now: int) -> bool:
    """The cap keeps a channel quiet. A request with its own thread disturbs nobody there."""
    recent = {who for who, at in conn.get("notice_times", {}).get(item["channel"], {}).items() if at > now - NOTICE_WINDOW}
    return author not in recent and (bool(item.get("claim")) or len(recent) < NOTICE_LIMIT)


def notice_due(item: dict, message: dict, ticket, level: str, now: int, oldest: bool) -> str:
    previous = item.get("notices", {}).get(message["author"]["id"], {})
    if ticket and not previous.get("ticket"):
        if not item.get("reminded") or previous.get("id") and previous.get("source") == ticket[0]["id"]:
            return "ticket"
    if item.get("reminded"):
        return ""
    if now - message["got"] >= REMINDER:
        return "reminder" if oldest else ""
    if previous or level == "free" and now - message["got"] < NOTICE_WAIT:
        return ""
    return "very_busy" if level == "very_busy" else "busy"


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
