"""The ten labels an event can carry. The order of KINDS is fixed: the questions,
the recordings and the siege page all rely on it."""

KINDS: tuple[str, ...] = (
    "scouts",       # reconnaissance: probing for what is there
    "swarm",        # flood from many sources
    "ram",          # flood from one source
    "knights",      # password guessing
    "ladder_crew",  # SQL injection and other injection into queries or paths
    "archers",      # cross-site scripting: aimed at the application's users
    "impostor",     # stolen login or session
    "catapult",     # remote code execution
)

NON_ATTACKS: tuple[str, ...] = ("benign", "festival")

ALL_LABELS: tuple[str, ...] = KINDS + NON_ATTACKS
