// For a bash stand-in agent that starts a turn on what is typed to it. `next_message` sets $line to one typed message: like a real agent
// it takes a message of several lines as one. A turn per line ran a harness notice past a test's pauses and over the stop under test
// (2026-12-01, final-accept-wire). Lines are joined by a space; a message ends after 1 s without a further line.
export const NEXT_MESSAGE = 'next_message() { local more; read -r line || return 1; while read -r -t 1 more; do line="$line $more"; done; }';
