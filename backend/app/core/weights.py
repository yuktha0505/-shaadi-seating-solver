"""Documented objective weights for winter-aware Indian wedding seating."""

from dataclasses import dataclass


@dataclass(frozen=True)
class ObjectiveWeights:
    """
    Integer objective weights used by the CP-SAT solver and preference auditor.

    All constraints weighted here are SOFT preferences; hard constraints
    (capacity, wheelchair accessibility, incompatibilities, pinned tables)
    are enforced unconditionally and never traded off in the objective.
    """

    elderly_warm_sheltered_bonus: int = 25
    elderly_draught_penalty: int = -40
    vip_preferred_zone_bonus: int = 18
    preferred_zone_match_bonus: int = 10
    warm_preference_bonus: int = 8
    quiet_zone_bonus: int = 6
    family_cohesion_bonus: int = 20
    family_pair_bonus: int = 3


DEFAULT_WEIGHTS = ObjectiveWeights()
