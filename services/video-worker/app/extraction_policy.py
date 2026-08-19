from __future__ import annotations


def must_cut_policy_block() -> str:
    return (
        "Core decision rule: first identify what MUST be cut from the template layer. "
        "There are four must-cut classes. "
        "(1) Template background video/gameplay layer: any non-source background footage such as Minecraft, Subway Surfers, parkour, runner gameplay, or any other decorative background video behind or around the real material. "
        "(2) Template subtitle layer: subtitle text, subtitle animation, karaoke highlights, caption bands, or any recurring caption decoration added by the template. "
        "(3) Template overlay character layer: cartoon characters, reaction cutouts, floating heads, facecam circles, meme bubbles, speaker bubbles, or decorative stickers that belong to the template rather than the source material. "
        "(4) Source-creator self-promotion layer, including source-editor promotion: an Instagram profile page/card or profile B-roll for the source author; an avatar, username/handle, Follow button, follow/subscribe badge, social-handle watermark, link-in-bio prompt, creator end card, or generation/editor tool watermark (for example Pika, Runway, CapCut, or an AI-video model mark). This class is never reusable material. A tool/editor watermark burned inside an otherwise useful panel still makes that interval dirty unless it can be cropped away without losing the real material. Product branding, labels, signs, and app logos that are naturally part of the subject are not editor watermarks. Exclude every pixel of a small creator/editor overlay; when a profile card or end card fills the meaningful content area, use full_green for that interval. The configured source creators are @griffins.tech, @technerdpeter, @codewith.peter, @codewithpetergriffin, @fullstackpeter, and @petercodelogic. "
        "Anything that is NOT clearly one of those four must-cut classes should be treated as true source material and preserved. "
        "Do NOT cut a region merely because it contains text, a white panel, a black panel, UI, screenshots, people, or game-like imagery; cut it only if it clearly belongs to the template layer rather than the source material. "
        "Do NOT use a texture blacklist. Sky, stone, grass, tunnels, HUD-like graphics, subway tracks, or runner scenes are must-cut only when they are part of the template background layer outside the real material."
    )


def preserve_policy_block() -> str:
    return (
        "Preservation rule: once the must-cut layers are excluded, everything else is source material that must stay. "
        "Source material panels can be ANY size and can sit ANYWHERE in the frame, including edges and corners: small product logo cards, app icons, brand badges, stickers showing source content, and floating side panels are source material too. A source creator's own profile/follow/handle promotion is the explicit exception and must be cut. "
        "Do not classify a panel as a template sticker or template overlay merely because it is small, floating, or peripheral; it is a must-cut overlay only when it clearly belongs to the template layer rather than the source content. "
        "Box EACH separate source panel as its own region; multiple regions per frame are expected. Do not merge separate panels into one box, and do not skip a panel because it is small or peripheral. "
        "Appearance is never proof of layer membership. Burned-in captions, labels and names (for example Pokemon names such as Pikachu or Caterpie), people, cartoon or game characters, gameplay, a game HUD, and a game world can all be intrinsic parts of the source subject and must stay. "
        "Cut such pixels only when independent temporal or structural evidence proves that they belong to an OUTER recurring template/decorative layer—for example, a trusted recurring negative-profile track, a registered template asset, or cross-frame motion that is independent of the source content. A category guess from a single frame is not sufficient proof. "
        "Never let a keep box extend past a proven source panel edge into a separately proven outer template layer; if one box would span both, tighten or split it only at the independently established layer boundary. "
        "When uncertain, preserve the possible source material and mark the boundary as lower confidence rather than shaving it away."
    )
