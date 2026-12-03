// For a bash stand-in agent that starts a turn on what is typed to it. `next_message` sets $line to one typed message: like a real agent
// it takes a message of several lines as one. A turn per line ran a harness notice past a test's pauses and over the stop under test
// (2026-12-01, final-accept-wire). Lines are joined by a space; a message ends after 1 s without a further line.
// The wait that ends a message is a parameter: a test on a scaled clock (test/helpers/clock.js) uses a shorter one, because that wait
// is the test's own clock and not the server's.
export const nextMessage = (waitSec = 1) => `next_message() { local more; read -r line || return 1; while read -r -t ${waitSec} more; do line="$line $more"; done; }`;
export const NEXT_MESSAGE = nextMessage(1);
