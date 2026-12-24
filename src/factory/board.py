"""Run-scoped stdio MCP adapter for the Agensh shared-context engine."""

import asyncio
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
if sys.version_info < (3, 10):
    sys.exit("Agensh requires Python 3.10+.")
from shared_lessons import SharedLessons, content_cap
from verifier import verify_note


TOOLS = [
    {
        "name": "read_board",
        "description": "Read current ticket claims, check results and untrusted peer notes.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "post_note",
        "description": "Share an observation (100 characters) or suggestion (300, change=... | evidence=...). Never include secrets.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": ["OBSERVED", "SUGGESTION"]},
                "text": {"type": "string", "maxLength": 300},
            },
            "required": ["kind", "text"],
            "additionalProperties": False,
        },
    },
]


def active_run():
    state = json.loads((folder.parent.parent / "state.json").read_text("utf-8"))
    run = state["run"]
    if not run or run["id"] != folder.parent.name or not run.get("agensh"):
        raise ValueError("This Agensh run is no longer active.")
    task = run["tasks"][ticket - 1]
    if task["attempt"] != attempt or task["phase"] != "working":
        raise ValueError("This ticket attempt is no longer active.")
    return run


async def snapshot(run):
    board = SharedLessons(run["id"])
    notes = []
    for index, task in enumerate(run["tasks"], 1):
        if task["phase"] in ("gathering", "working", "verifying"):
            await board.note(index, "CLAIM", f"PIX-{index}: {task['title']}"[:100])
        elif task["phase"] in ("review", "done", "failed"):
            status = task["phase"]
            kind = "FAIL" if status == "failed" else "FACT"
            await board.note(index, kind, f"PIX-{index}: {status} - {task['title']}"[:100])
        # A retry supersedes its predecessor's notes, but not the audit history.
        file = folder / f"{index}-{task['attempt']}.json"
        if task["phase"] != "queued" and file.exists():
            notes.extend(json.loads(file.read_text("utf-8")))
    for note in sorted(notes, key=lambda n: n["timestamp"])[-40:]:
        if note["kind"] not in ("OBSERVED", "SUGGESTION"):
            raise ValueError("Unexpected peer note type.")
        await board.note(note["ticket"], note["kind"], note["text"])
    entries = await board.read()
    return "\n".join(f"[PIX-{e['thread_id']} / {e['type']}] {e['content']}" for e in entries)


def publish(args):
    kind, text = args.get("kind"), args.get("text")
    if kind not in ("OBSERVED", "SUGGESTION") or not isinstance(text, str):
        raise ValueError("Use OBSERVED or SUGGESTION and provide text.")
    if len(text.strip()) > content_cap(kind):
        raise ValueError(f"{kind} is limited to {content_cap(kind)} characters.")
    note, _ = verify_note({"type": kind, "content": text})
    if not note or not SharedLessons("check").prepare(ticket, kind, note["content"]):
        raise ValueError("Provide a meaningful note. Suggestions require real evidence=.")
    # One writer per attempt. Atomic replacement lets peers read without a shared lock.
    file = folder / f"{ticket}-{attempt}.json"
    notes = json.loads(file.read_text("utf-8")) if file.exists() else []
    if len(notes) >= 12:
        raise ValueError("Limit of 12 notes per attempt reached.")
    notes.append(
        dict(ticket=ticket, kind=kind, text=note["content"], timestamp=int(time.time() * 1000))
    )
    temporary = file.with_suffix(".tmp")
    temporary.write_text(json.dumps(notes), encoding="utf-8")
    temporary.replace(file)
    return f"Posted to the team as PIX-{ticket}."


async def serve():
    for line in sys.stdin.buffer:
        request = json.loads(line)
        if "id" not in request:
            continue
        response = {"jsonrpc": "2.0", "id": request["id"]}
        method = request.get("method")
        params = request.get("params", {})
        if method == "initialize":
            response["result"] = {
                "protocolVersion": "2025-06-18",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "pixel-agensh", "version": "1.0.0"},
            }
        elif method == "ping":
            response["result"] = {}
        elif method == "tools/list":
            response["result"] = {"tools": TOOLS}
        elif method == "tools/call":
            failed = False
            try:
                run = active_run()
                if params.get("name") == "read_board":
                    text = await snapshot(run)
                elif params.get("name") == "post_note" and isinstance(params.get("arguments"), dict):
                    text = publish(params["arguments"])
                else:
                    raise ValueError("Unknown board tool or invalid arguments.")
            except (ValueError, OSError) as error:
                text, failed = str(error), True
            response["result"] = {"content": [{"type": "text", "text": text}], "isError": failed}
        else:
            response["error"] = {"code": -32601, "message": "Method not found"}
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "--check":
        print(json.dumps(sys.executable))
    else:
        folder = Path(sys.argv[1])
        ticket, attempt = map(int, sys.argv[2:4])
        if "--snapshot" in sys.argv:
            sys.stdout.buffer.write(asyncio.run(snapshot(active_run())).encode("utf-8"))
        else:
            asyncio.run(serve())
