from __future__ import annotations


def must_cut_policy_block() -> str:
    return (
        "Core decision rule: first identify what MUST be cut from the template layer. "
        "There are only three must-cut classes. "
        "(1) Template background video/gameplay layer: any non-source background footage such as Minecraft, Subway Surfers, parkour, runner gameplay, or any other decorative background video behind or around the real material. "
        "(2) Template subtitle layer: subtitle text, subtitle animation, karaoke highlights, caption bands, or any recurring caption decoration added by the template. "
        "(3) Template overlay character layer: cartoon characters, reaction cutouts, floating heads, facecam circles, meme bubbles, speaker bubbles, or decorative stickers that belong to the template rather than the source material. "
        "Anything that is NOT clearly one of those three must-cut classes should be treated as true source material and preserved. "
        "Do NOT cut a region merely because it contains text, a white panel, a black panel, UI, screenshots, people, or game-like imagery; cut it only if it clearly belongs to the template layer rather than the source material. "
        "Do NOT use a texture blacklist. Sky, stone, grass, tunnels, HUD-like graphics, subway tracks, or runner scenes are must-cut only when they are part of the template background layer outside the real material."
    )


def preserve_policy_block() -> str:
    return (
        "Preservation rule: once the must-cut layers are excluded, everything else is source material that must stay. "
        "When uncertain, preserve the possible source material and mark the boundary as lower confidence rather than shaving it away."
    )
