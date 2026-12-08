#!/usr/bin/env python3
"""Stop the agent of a turn whose CLI client is being killed (TASK-280).

A turn runs inside Hermes's long-lived gateway: killing `hermes -z` only detaches ("accepted work continues at the
gateway"), so only `session.interrupt` stops it. A new session reports its id in the usage file, which a killed client
never writes, so the turn is found by its message: the first session that got this exact text since the turn started.

Usage: HERMES_HOME=<profile home> mcb_stop_turn.py <turn start, epoch seconds>, the message on stdin.
Prints `stopped <session id>`; exit 1 when no session has the message, or the gateway refused or did not answer.
"""
import asyncio
import os
import sqlite3
import sys


def find_session(home, message, since):
    db = sqlite3.connect(f"file:{os.path.join(home, 'state.db')}?mode=ro", uri=True, timeout=10)
    try:
        row = db.execute(
            "select session_id from messages where role = 'user' and timestamp >= ? and rtrim(content, char(10)) = ? "
            "order by timestamp limit 1", (since, message.rstrip("\n"))).fetchone()
    finally:
        db.close()
    return row[0] if row else None


async def interrupt(session_id):
    from hermes_cli.gateway_client import connect_gateway

    async with connect_gateway() as client:
        snapshot = await client.rpc("session.resume", session_id=session_id)
        await client.rpc("session.interrupt", session_id=snapshot["stored_session_id"],
                         execution_generation=snapshot.get("execution_generation", 0))


def main():
    session = find_session(os.environ["HERMES_HOME"], sys.stdin.read(), float(sys.argv[1]))
    if not session:
        sys.exit("not found")
    asyncio.run(asyncio.wait_for(interrupt(session), 20))
    print(f"stopped {session}")


if __name__ == "__main__":
    main()
