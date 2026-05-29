# ProjectX: Scene Engine Architecture Refactoring Plan (Final!)

## 1. Context & Problem Statement
Currently, the `scene_intelligence.py` module acts as the "brain" for determining scene types, visual strategies, and candidate scoring. However, it suffers from two critical architectural flaws:
1.  **Domain Overfitting:** It is heavily hardcoded with domain-specific logic for `levels.fyi` and "software engineer compensation". This causes severe regressions when running other campaigns (e.g., `heytoken.ai` ads or general AI concepts).
2.  **Rule-Based "Pseudo-Intelligence":** It uses fragile regex/substring matching to guess the scene type (`proof`, `reaction`, etc.) instead of relying on the LLM's semantic understanding.

**Goal:** Refactor the Scene Engine into a layered architecture:
`LLM (Semantic Intent)` -> `Core Engine (Guardrails & Generic Logic)` -> `Adapters (Domain-Specific Plugins)`

---

## 2. Near-Term Refactoring Phases (The Foundation)

### Phase 1: Decoupling via the Adapter Pattern (P0 - Immediate Action)
Extract the `levels.fyi` hardcoding from the core engine into a pluggable adapter.
*   **Create Interface:** `app/adapters/base_adapter.py` with `can_handle` and `adapt_directive`.
*   **Extract Logic:** Move all URL builders and `_PROOF_TOKENS` to `app/adapters/levels_fyi_adapter.py`.
*   **Clean Core:** Remove domain logic from `scene_intelligence.py` and implement an adapter registry.

### Phase 2: Shift Intelligence to the LLM (Semantic Intent) (P2)
*Crucial constraint: Do NOT add a new LLM call per scene to avoid latency.*
*   **Merge into Script Plan:** Update the existing script generation prompt to output a structured `SceneIntent` object (intent, visual_need, entities) alongside the script.
*   **Rules as Guardrails:** Use the LLM's intent as the primary driver, but keep the existing rules as a *post-LLM validation layer* (e.g., if LLM says TRANSITION but the line has "$", upgrade to PROOF).
*   **Metaphorical Prompting:** Instruct the LLM in the prompt to "describe visuals as concrete, filmable scenes, never use abstract nouns" to solve the abstract concept problem without needing a separate engine.

### Phase 3: Candidate Scoring Cleanup (P1/P3)
*   **Phase 3.1 (P1 - Do Now): Implement Hard Constraints.** Restructure the scoring function to fail fast (e.g., score = 0 for SVGs or missing mandatory multi-brand matches).
*   **Phase 3.2 (P3 - Delayed): Embedding Scoring.** Deprioritize complex vector embedding scoring for now. Rely on the deterministic keyword scoring until Phase 1 and 2 are fully stable.

### Phase 4: Final Core Cleanup (P0)
*   **`generated_visuals.py`:** Remove hardcoded text like "Levels.fyi Data Explorer" and "Ask: Bay Area Senior SWE pay". These must be dynamically populated from the `directive` (e.g., `directive.get('entities')` or a generated title).
*   **`page_capture.py`:** Generalize popup detection. Change "download the levels.fyi app" to generic terms like "download the app", "sign up", "subscribe".
*   **`visual_director.py`:** Remove `_has_comp_signal` if it relies on specific domain jargon like "tc" or "equity" unless it's broadly applicable to all financial concepts.
*   *Note:* General proof signals like "$", "salary", "chart", and "ranking" are valid core concepts and should remain in the core engine as guardrails for classifying `PROOF` scenes.

---

## 3. The 5 Pillars of a World-Class Scene Engine (Long-Term Roadmap)

Once the foundation (Adapters) is stable, we must implement these pillars to achieve Opus Clip/Hollywood-level quality:

1.  **Visual Continuity (Global Palette) [P0]:** Prevent the "hodgepodge" look. The script plan stage must decide a global constraint for the video (e.g., "Only use Web Captures" or "Only use Pexels Realism"). All scene strategies must obey this global palette.
2.  **Audio-Visual Beat Matching [P1]:** Transition from text-driven to audio-driven editing. Use `faster_whisper` word-level timestamps and pause detection to ensure every B-roll cut lands exactly on an audio pause or emphasis, never in the middle of a spoken word.
3.  **Top-3 Vision-in-the-Loop Validation [P1]:** Keyword searching is blind. Take the top 3 keyword-scored candidates and pass a keyframe to a Vision Model (Gemini/GPT-4o) with a simple yes/no question: *"Does this image clearly contain [Required Entities]?"*. Discard failures immediately.
4.  **Duration Intelligence (Information Density) [P1.5]:** Stop using fixed durations. A data chart needs 3-4 seconds to read; a reaction GIF needs 1 second. The entry and exit points of B-roll must be dynamically calculated based on the audio rhythm AND the visual density of the asset.
5.  **Spatial Awareness & Smart Ken Burns [P3]:** (Deferred until live-action templates) Implement subject saliency detection to ensure B-roll doesn't cover faces, and add intelligent slow-pan (Ken Burns) effects to static images.

---

## 4. Reality Check: The Gap to World-Class (Current Status: 7.5/10)
Following the major refactoring, the architecture is highly scalable (9/10), but we are still missing key components to reach true "world-class" status (TikTok top creator level):

1.  **Metaphorical Intelligence (Unsolved):** We still struggle to translate highly abstract concepts ("friction", "latency", "synergy") into concrete visual searches without resorting to generic stock or text-heavy generated cards.
2.  **Silent Provider Fallbacks (Medium Risk):** If a specific search strategy (e.g., `webpage_capture`) fails completely, the scene might render empty or fall back ungracefully. We need robust, multi-modal fallback chains.
3.  **Cross-Scene Contextual Memory (High Difficulty):** Scene 1 and Scene 3 might reference the same entity but retrieve visually disjointed assets because each scene is scored in isolation.
4.  **Rendering Expressiveness (6.5/10):** While Beat Matching and Duration Intelligence are implemented, the video lacks advanced transitions, smart cropping (Saliency), and dynamic camera movements (Ken Burns) that make a video feel "alive".

---

## 5. Success Criteria (Regression Testing)
Before marking the refactor as complete, the following scenarios must execute flawlessly without cross-contamination:
1.  **Levels.fyi Salary Comparison:** Must successfully invoke `LevelsFyiAdapter` and construct specific data URLs.
2.  **heytoken.ai Ad:** Must bypass the salary logic entirely and utilize generic product/CTA rules, using the provided product assets.
3.  **General AI Concept/Education:** Must fall back gracefully to Pexels/Generated visuals without attempting to scrape non-existent product pages.