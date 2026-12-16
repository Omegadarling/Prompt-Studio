# Prompt Studio — 1.30.0

**Workspace preferences** has separate sounds for script completion, errors, and Fix with AI. Preview any cue and raise the shared sound volume up to 400%.

**Timeline** edits the timing of every part of a script again. Each timed action has **Start**, **End** and **Duration** fields and can be dragged. A shot whose actions overlap, such as a line spoken during an action, used to be shown read-only; it now gets a bar for each action, and applying a change rewrites only the numbers you changed. Ordinary wording such as "one hand" or "three steps" no longer locks a shot. See *Adjust timing in Timeline view* below.

**Fix issues with AI** now knows how to fix what it reports. Every format issue is sent to the model together with a concrete built-in instruction (for example, exactly what a summary must start with, or where `[Shot 1]` goes), so you no longer need to write that guidance yourself. In a storyboard, a wrong or unrecognized task label at the start of a summary is corrected automatically, without a model request.

**Fix issues with AI** also no longer fails as a whole when a long storyboard is too much for one reply. It now repairs a long storyboard **one part at a time**, keeps every part that passes the checks, and tells you which parts it left as they were and why. With Ollama or LM Studio a fix shares one 30-minute window across its requests, and the status line shows the part being fixed. Replies from chat-style cloud models are also read more forgivingly: bold or heading-style field names, labels such as "Chunk 2:" or "Non-diegetic music:", code fences and surrounding commentary no longer make a fix fail. When a reply still cannot be applied, the status now says **which check stood in the way**, and the model is asked once more with that reason. See *Fix issues with AI* below.

Full script generation with Ollama or LM Studio now requests up to **32,768 reply tokens**, up from 12,288. Ollama also receives a 65,536-token context window to leave room for both the prompt and the longer answer. LM Studio's loaded context remains controlled by its server. The 30-minute generation timeout is separate. Length-limit errors now show the requested allowance and the generated token count when reported. Expansion, compact correction patches, explicitly requested repairs, media analysis and cloud limits retain their prior allowances.

Storyboard generation automatically fixes common formatting errors as well as subject/reference errors. It cleans up JSON wrappers and trailing commas, numbers returned as text, retention labels, language brackets, optional fields and event ordering. Missing descriptions or continuation text can receive **one focused correction request** using the selected model, combined with any unresolved subject/reference assignments. Existing scene wording, dialogue and timestamps stay fixed. Progress shows the repair and the result includes a review reminder. This shares the existing time budget and may add one model call, including with a selected cloud provider. Incomplete replies, conflicting timing and unsafe corrections still preserve your previous result. Verbatim uses its separate compiler and is unchanged.

Local script generation with **Ollama or LM Studio now has up to 30 minutes**, including model loading, optional Fluff expansion and automatic correction. The browser waits for that full budget plus a short delivery margin. Creative cloud storyboards allow five minutes overall to accommodate a formatting correction; cloud calls retain their two-minute per-call limit. Media analysis keeps its existing limit. A separately requested AI fix with Ollama or LM Studio shares the same 30-minute window across all of its requests; a cloud fix allows ten minutes overall with the two-minute per-call limit.

Generation now shows a live step list beneath the Generate button: preparing, optional scene expansion, model writing or storyboard planning, formatting, validation, and any automatic correction. Completed steps stay visible with elapsed times. Long model calls show that the app is waiting for a response; the list follows actual processing stages without estimating a completion percentage. Failed requests keep your source and previous result.

**Verbatim — split and time only** preserves the wording and order of **What happens in your video?**, while adding the full H3 fields and timed chunk structure. Script-change instructions are inactive in this mode and remain saved for later. The model plans the structure; the application copies the scene text from your source. Estimated times guide the video model and are not a guarantee of performance timing.

Use plain scene prose for Verbatim. Existing H3 tags and timing that cannot fit a chunk without changing your words produce an explanation and leave the previous result in place. Storyboard Director uses a separate local clock for each chunk, so original global timestamps needed in later chunks require Faithful mode to convert them. Verbatim results keep AI rewriting and timeline rearrangement disabled; edit your brief and generate again to preserve its wording.

Format checks distinguish detected errors and warnings from general **Review reminders**. Reminders appear once in a collapsed section and do not mean your script needs fixing. A result with only reminders passes the structural checks; reminders alone never trigger an AI repair request.

Click a section heading to collapse or reopen it: projects, workspace preferences, video settings, scene brief, script changes, voices, references, shared continuity, script/timeline, and the storyboard report. Your text and selections stay intact. Open/closed choices are remembered in this browser, separately from saved projects. Sections reopen when an invalid field or a new result needs attention. AI connection and Fine-tune the rewrite also remember their open/closed state.

Use **Summarize video** below **What happens in your video?** to turn a short clip into an editable chronological brief. Clips can be up to two minutes, with no fixed source-file size limit; the selected Ollama vision model analyzes six sampled frames without audio. An empty brief fills automatically. Existing text gets a preview before replacement. Suggested character names appear under **Character voices**; choose **Add suggested characters**, then select their voices. Review the result, since brief actions between samples can be missed.

Turn a video brief into an editable MiniMax H3 prompt, or a script for ComfyUI's H3 Storyboard Director. Prompt Studio follows MiniMax's official writing guides and checks the resulting structure. It formats prompts; it does not generate video or run ComfyUI.

## Adjust timing in Timeline view

After generating or pasting a script, choose **Timeline** above the output. Each shot is listed with its timed actions; storyboard shots stay inside their original chunks. Select an action and type its **Start** and **End** (or **Duration**) in seconds, or drag it. Tab moves to the next field. The total shot and clip length stays fixed.

A shot is shown in one of two ways:

- **Blocks that share time**, when its actions follow one another. The blocks fill the shot. Changing a start or an end moves the edge shared with the neighboring block, so one part gets more time and the other less. Drag a block, or use Move earlier and Move later, to change the order.
- **A bar for each action**, when actions overlap (a line spoken during an action, two things at once), are written out of time order, or carry a time outside the shot. Every action has its own start and end. Drag the bar to move it, or drag an edge to change where it starts or ends; a dragged time lands on a tenth of a second, and exact values can be typed. Other actions do not move, and the script keeps its wording and order: only the numbers you changed are rewritten.

Choose **Time each action separately** above a shot of blocks to switch it to bars, for example to leave a pause between two actions or to let them overlap. **Back to blocks that share time** switches back. Switching resets that shot's unapplied changes; changes to other shots are kept.

An action timed outside its shot, or ending before it starts, is marked **needs new times**. Select it and set times inside the shot to correct it.

Timeline edits are staged. Choose **Apply & return to script** to write the new cue times, and any new order, into the output, or **Discard & return to script** to keep the original. Choosing Script with pending edits asks you to apply or discard first. Applying runs the normal format check without an AI request. Save the project after applying to keep the result.

This is a simple script timing editor. It leaves composition text, reference definitions, dialogue wording, sound fields, shared continuity, and source input in place. Blocks cannot move between shots or storyboard chunks. Untimed prose may be split into parts with clearly marked estimated timings; just opening the timeline changes nothing. A shot is read-only, with its full text shown, only when there is nothing safe to retime: no `[Shot 1]` heading, shot cuts that do not form a valid order, unclosed dialogue or quotes, a single untimed sentence, or untimed prose that words its own times ("after two seconds"). Fix those in Script view. Review continuity after retiming or rearranging actions.
Fresh browser workspaces start in **ComfyUI Storyboard Director**. Use **Output format** to switch to an ordinary H3 prompt. Saved projects reopen in their saved format.

Drag the divider between the brief and output to give either side more room. The split is remembered in this browser. Focus the divider to use Left/Right arrow keys; press Enter or double-click to restore equal widths. Small screens keep the stacked layout.

## Notification sounds

Open **Workspace preferences** above the two columns. Choose **Chime**, **Bell**, **Soft pop**, **Arcade**, **Glass taps**, **Fanfare**, **Double beep**, **Resolve**, or **None** for each event. Each **Preview** uses the shared **Sound volume** setting. At 100% the original sounds have their previous level. Raise the slider to 400% for more volume, or set it to 0% to mute all three.

- **Completion sound** plays when a script is ready for review or timeline edits are applied.
- **Error sound** plays when a generation or AI fix request fails.
- **Fix with AI finished** plays when a fix returns a result, including when it leaves the draft as written.

The choices and volume are saved in this browser. If you had a completion sound enabled before 1.30.0, the upgrade keeps it and assigns Double beep to errors and Resolve to finished fixes. A fresh browser starts with sounds off. The cues are generated locally.

## Fix issues with AI

When a format check reports errors or detected warnings, use **Fix issues with AI** beneath them. The app already attaches its own concrete instruction to each reported issue, so guidance is not needed for ordinary format errors. The optional **Guidance for the fix** box lets you explain what to prioritize, such as “Keep the dialogue exactly as written and fix only the timing cues.” After editing the script, use **Check format** to refresh the issues first. For a checked result without issues, **Request an AI edit** lets you supply a specific editing request. General review reminders do not enable repair by themselves. Verbatim results keep AI rewriting disabled to protect the source wording.

A summary must start with a task label in square brackets, such as `[reference generation]`; the allowed labels are keyframe completion, reference generation, video editing, video continuation, audio reuse and audio reference. In a Storyboard Director script the label is always `[reference generation]`, so the app replaces a wrong one such as `[storyboard]` or `[Reference]` and adds a missing one. In an ordinary full-reference prompt an unrecognized label is left for you or the AI fixer, because several task types can be valid there.

Prompt Studio automatically formats official summary task prefixes and adds stable speaker IDs beside clearly identified dialogue speakers before checking generated output. The same IDs are reused across shots and chunks; spoken words and timing stay intact. For an existing draft with only these formatting errors, use **Fix issues with AI** with guidance empty: the app can apply the format fixes immediately without a model request. Undo remains available. If several characters could be speaking, identify the speaker in your brief or guidance; the app does not guess ownership.

The selected model gets the current edited result, its reported issues, your original brief and constraints, and your guidance. A single H3 prompt or a short storyboard is repaired in one request (up to about 4,500 characters with a local model, 9,000 with a cloud model). A longer storyboard is repaired **one part at a time**: only the chunks with reported issues, or every chunk plus the shared continuity when you add guidance or an issue spans chunks. Each part is a small request of its own, and the status line shows which part is being fixed. A part is kept as soon as the whole assembled script checks out better, so a slow, cut-off, or malformed reply costs only that part. When the fix finishes, the status names any part left as it was and quotes the check that stood in the way, for example a protected sound setting or a new format issue the reply would have added. If a complete reply cannot be applied, the app asks once more for that part and tells the model exactly what was wrong; one fix makes at most three such follow-up requests, and a failed or cut-off reply is never re-sent. Two failed requests in a row stop the fix early and keep what was already repaired. Without guidance a reply must clear at least one reported issue to be applied; with guidance, an edit that adds no new issue is applied as you asked. With a cloud provider each request counts toward normal API usage. Fixes can be applied even when issues remain: a repair with fewer format errors can be kept, with any new format errors clearly marked. If a returned part cannot be kept whole, the app keeps the fields from it that improve the checks, including the usable fields of a reply that is missing a section, and checks the assembled script again. Local format fixes are kept even when the model's own changes are refused. Selected constraints such as exact words, sound settings, and source availability stay protected. The issue list refreshes after each completed attempt and shows fixed, new, and remaining counts. **Undo AI fix** restores the preceding result, including both storyboard inputs and the timing report. Failed or incomplete replies keep your draft; if no useful change can be retained, the current script stays in place. Some creative, timing, and reference checks still need your judgment. Save the project to keep a repaired result; repair guidance is temporary and is not included in saved/exported projects.

## Start locally

Install **Node.js 22 or newer**, then open a terminal in this project and run:

```sh
npm start
```

Open **http://127.0.0.1:17943**. There are no npm dependencies to install.

Open **AI connection** and choose your provider:

- **LM Studio:** on the model-hosting computer, start LM Studio’s API server and enable **Serve on Local Network**. In Prompt Studio choose LM Studio, enter that node’s displayed address (for example `http://lm-node.local:1234`), click **Refresh models**, choose a model, and **Save connection**. Addresses ending in `/v1` are also accepted. If that node requires authentication, paste its API token in the optional token field. Saved tokens belong to their node address; blank keeps the token saved for that same address. Refresh only reads the model list. It may include downloaded models that LM Studio will load on the first generation when Just-In-Time loading is enabled. Media descriptions and video summaries still require Ollama. [LM Studio LAN setup](https://lmstudio.ai/docs/developer/core/server/serve-on-network), [model-list behavior](https://lmstudio.ai/docs/developer/openai-compat/models).
- **Ollama:** enter `http://127.0.0.1:11434` for Ollama on the same computer as Prompt Studio, or your own LAN endpoint such as `http://ollama.local:11434`. Choose an installed model from the Model dropdown, then Save connection. Use Refresh models after changing the address or installing another model; no model name is required to load the list. The manual-entry option remains available. An image-capable model is needed to describe pictures or sampled video frames. The initial model default is `qwen3.5:latest`; the app does not install it for you.
- **OpenAI / Anthropic:** choose the provider, paste its API key, and click **Refresh models**. Choose a model from the returned menu, then **Save connection**. You can also enter a model ID manually. Refresh reads account metadata without generating text or activating the connection. Leave the key blank to retain a previously saved key or use `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` from the server environment. Both providers support prompt generation, storyboard generation, Fluff up, and AI repair; normal API charges apply to generation.
- **OpenRouter:** choose OpenRouter, paste your API key, and enter a model ID. Click **Test connection**, then **Save connection**. Leave the key blank to retain a saved key or use `OPENROUTER_API_KEY` from the server environment. This optional cloud provider incurs normal API charges. Automatic media descriptions and brief-based asset suggestions require Ollama.

`localhost` always means **the computer hosting Prompt Studio**, which may differ from the device running your browser. A shared Ollama server must already permit LAN access. Prompt Studio does not change firewalls, start Ollama, install models, or switch providers automatically.

**Test connection** reads metadata without generating text. **Save connection** persists the provider, address, and model on the server. Saved settings take precedence over environment defaults.

OpenAI's menu filters known image, audio, embedding, moderation, realtime, and other specialized models from its general model catalog. The catalog does not advertise endpoint capabilities, so a listed model may still reject a particular generation request; manual model IDs remain available. Anthropic's menu follows the API's paginated list. Refresh never silently replaces your selected model.

Saved API keys are separate from scenes and project exports. The desktop default stores them under `%LOCALAPPDATA%/Prompt Studio/credentials` on Windows, or `~/.config/Prompt Studio/credentials` elsewhere, outside the project folder. An explicit settings path uses a sibling `credentials` directory; `H3_CREDENTIALS_DIR` can override that location. Files use private permissions where supported and are not encrypted by the app. The UI receives only whether a key is configured, never the saved key itself.

## Save and reuse a project

Enter a **Project name** in **Your projects**, then choose **Save project**. It keeps your brief, rewrite instructions, scene settings, reference cards and original files, character voices, and editable output in this browser. Unfinished fields and references hidden by the current mode are kept too.

The scrollable **Saved projects** list shows every project saved in this browser at this site address, with names, dates, and a total count. **Refresh** reloads the list; it also refreshes when you return to the tab. Choose a scene and click **Open project** to continue. **Save project** updates that saved scene; **Save a copy** creates a separate variation you can rename. Opening over unsaved changes asks before replacing your workspace. Reopening makes no AI request and leaves your AI connection unchanged. Use **Check format** to recheck restored output.

**Duplicate** copies the selected saved version into a separate entry with a copy name, including its reference files and output; it leaves your open workspace unchanged. To copy your latest unsaved edits instead, use **Save a copy**. **Delete** asks you to confirm the selected project before removing it from the library. An open draft stays available to save again, and exported backups are unaffected.

**Export file** downloads a `.promptstudio.json` backup including reference media. **Import file** opens that backup on another device or browser; choose **Save project** to add it to that browser's library. Project files support up to 128 MiB, including embedded media. Original per-file media limits still apply.

Saved projects belong to this browser profile and site address. They do not automatically sync between devices, and clearing browser data removes them. Export copies you want to keep independently. Saving is explicit; unsaved edits are not automatically restored after closing the page.

## Format a prompt

1. Paste a brief or source script, or drop a `.txt` or `.md` file into the input. Optionally describe your changes in **How should this script change?** below it.
2. Keep **H3 prompt** as the output format, choose the generation mode, and enter the intended duration.
3. In a reference mode, add asset cards manually, add files to draft descriptions, or choose **Suggest assets from brief** for clearly labeled guesses. Edit descriptions and arrange cards to match your H3 reference order.
4. Optionally add **Character voices**, match each name to your brief, and choose a preset. Choose event timing and any creative, sound, music, or exact-text options.
5. Format, review the checks and wording, then copy or download the result. The output remains editable; rechecking does not request another model generation.

| H3 mode | Reference cards |
| --- | --- |
| Text to video | No active references. Existing cards remain available when switching back. |
| First frame | One Picture describing the opening frame. |
| First + last frame | Two Pictures: Picture 1 opens; Picture 2 ends. |
| Last frame | One Picture describing the final frame. |
| Full reference | One or more Picture, Audio, or Video cards, each describing its role and exclusions. |

**Cued timing** (the default) asks for explicit seconds for every distinct action, reaction, spoken line, camera change and synchronized sound. If you omit timing, the formatter estimates a complete schedule, using cues such as `From 0.000 to 2.000 seconds, ...` or `At 2.000 seconds, ...`. Sequential actions get separate cues. If you time only some events, those stay fixed and the remaining times are estimated around them. Static appearance and setting descriptions do not need timestamps. **Natural timing** avoids adding estimated cues to ordinary H3 prompts; supplied timing still matters. A time cue is not a camera cut. Review and edit estimates—text cues do not guarantee that a generated video performs an action at an exact frame.

Use **Exact text** for dialogue or on-screen wording that must appear verbatim, one item per line. This field remains protected even when you request creative revisions; remove a line from Exact text if you want it rewritten. Presence checks cannot establish correct speaker ownership or full creative fidelity.

### Tell the formatter what to change

Use **How should this script change?** for a separate editing prompt, such as: “Make the action more suspenseful, replace the final wave with a bow, and keep the camera locked.” Then choose **Format for H3** or **Build storyboard script** as usual. The original script stays unchanged in the input; your requested changes apply to the generated version.

Only specifically requested changes override the source script. Other details stay faithful, even with custom instructions. Selected duration, output format, timing and sound controls, reference roles, chosen voices, and Exact text remain binding. Change those controls or reference notes when you want different settings. Leave the field empty for the usual faithful formatting behavior.

Instructions support up to 6,000 characters and work with ordinary H3 prompts, Storyboard Director, and both stages of Fluff up. They are saved with your project; older projects open with this field empty. Adding instructions makes no separate AI request. Review the generated result: format checks cannot prove every creative instruction was followed. If source dialogue or source-only sound constraints change, review notes identify the difference without automatically forcing the old wording back.

### Fluff up a simple idea

Choose **Fluff up · lots of descriptive detail** in **Creative freedom**, directly below the brief, then format as usual. This expands a simple idea with concrete composition, lighting, color, texture, atmosphere, movement detail and camera wording while keeping its central idea and explicit constraints. Existing dialogue, reference facts, subject count, action order, timing, camera restrictions and ending take priority. It does not authorize new plot events, characters, dialogue, cuts or music.

Fluff up uses **two AI passes with the selected provider**: a focused descriptive expansion, followed by H3 formatting. It may take longer and uses more tokens than Faithful or Enrich the visual detail. With a cloud provider, both passes incur normal provider charges. Changing the option itself makes no request. The original brief stays unchanged in the input. If you also provide rewrite instructions, both stages follow those edits while preserving the rest of the source; failed expansion or formatting preserves the previous output.

A short idea targets roughly 180–300 words of main scene description, or 100–180 words per storyboard chunk, when useful detail and constraints allow it. These are guidance, not enforced lengths: review the result for adequate expansion and creative fit. The app flags very short results. Faithful remains the default; Enrich the visual detail remains the more restrained option. Existing format checks and the optional one-time Ollama correction still apply, with the 30-minute local generation deadline shared across all passes.

### Character voices

Click **Add character**, enter the character's name as used in your brief, and choose a named voice from **Adult female** or **Adult male**. Each group contains 15 presets covering different registers, textures, pacing, accents, and delivery styles. A preset fills in an editable speaking description; choosing another preset replaces that description. Remove a character's row to stop applying its voice. Voice rows and edits stay in the page when switching generation modes.

The character keeps their own name; the preset name is just a menu label. The formatter places voice directions with speaker identity in the main narrative, outside `<d>` dialogue tags. The app also inserts a missing selected direction when the generated text clearly identifies that vocal source; ambiguous or absent names remain flagged for review. This does not repair unrelated model formatting errors. In Storyboard Director mode, each applicable chunk receives its own direction and speaker IDs must stay consistent across chunks. Check the resulting voice ownership and any conflicting reference-audio direction before generating video.

Presets never add dialogue or make a silent character speak. Complete silence disables the directions while retaining the selected rows. These are fictional text performance presets, not recorded samples, audio previews, or voice cloning; they do not guarantee identical generated voices. The app supports up to 16 characters, names up to 80 characters, descriptions up to 1,000 characters, and 8,000 characters combined across names and descriptions. Keep descriptions to one paragraph without H3 markup.

### Reference cards and media

Picture, Audio, and Video numbering each have their own sequence. A Picture, an Audio, and another Picture become **Picture 1, Audio 1, Picture 2**. Descriptions retain their identity when reordered. If changing or removing cards changes a label mentioned in the brief, exact text, or remaining descriptions, formatting pauses for explicit reference review. Correct those mentions before continuing. Previous output is not rewritten automatically.

Uploaded media helps create a starter description:

- **Pictures:** PNG, JPEG, or still WebP, up to 10 MiB. The browser prepares an image up to 1280 pixels on its longest edge for Ollama vision.
- **Video:** browser-readable files up to 120 seconds, with no fixed source-file size limit. The browser decodes the source locally and sends only resized frames; decoding depends on browser and device capabilities. Attached videos still count toward the 128 MiB saved-project limit. The browser samples up to three frames. Descriptions cannot establish continuous motion between those frames or analyze the soundtrack.
- **Audio:** browser-readable files up to 24 MiB and 120 seconds. The browser converts audio to mono 16 kHz PCM WAV for optional local speech transcription. Descriptions report detected speech and duration; they do not analyze voice identity, timbre, music, or nonverbal sound effects.

Actual media observations are separate from guesses based on the brief. Review every drafted description. Existing descriptions, including edits made while a request runs, are preserved until you explicitly apply a proposed replacement. Attach the original media separately in your H3 workflow; Prompt Studio does not upload it to a video generator.

App input limits are 16,000 characters for the brief, 6,000 for exact text, and 24 asset cards with up to 6,000 characters each and 12,000 characters total after labels are added. Imported text files must also fit within 64 KiB. These are app limits, not claims about H3's generation limits.

## ComfyUI Storyboard Director export

Select **ComfyUI Storyboard Director** for the workflow **MiniMax H3 Storyboard Long Reference to Video – Turbo 4-Step v1.0.0**. This export targets the H3 Storyboard Director 1.0.0 script contract. The complete third-party workflow is not bundled, installed, or executed by this project.

Storyboard output uses full-reference prompts and accepts up to **nine global Picture references**. Audio and Video references need separate ComfyUI connections outside this preset. Match card order to the workflow's global reference image slots. **Storyboard Image anchors are separate**: a global appearance reference is not automatically a first or last frame.

The defaults are **10 seconds per chunk** and **4 chunks**. Choose more than zero and up to 15 seconds per chunk, and 1–8 chunks. The workflow quantizes each chunk's frame count at **24 fps** and trims **22 overlap frames** from every chunk after the first. At the defaults, each sampled chunk has 243 frames and the assembled result has 906 frames: **37.75 seconds**, not 40. The report beside the output gives the calculated duration and chunk ranges for your selected settings.

The browser gives you **two editable outputs**, each with its own copy and text-download buttons:

- **shared_continuity:** persistent character identity, setting and visual style that apply to every chunk. This is plain prose, without a `[shared]` heading, action sequence or dialogue.
- **script:** `[chunk 1]` through `[chunk N]`, each containing its own full-reference prompt, actions, dialogue and local timing cues. It does not include the shared text again.

Write times in your brief using the **whole video's clock**. Fresh storyboard generation creates a structured plan of subjects and globally timed events. The app then creates the shot labels, summary prefix, speaker IDs, reference definitions, retention rows and chunk-local cues. Multiple pictures can belong to one subject across different moments. Only subjects used in a chunk receive definitions there.

Continuing visual ranges are split at chunk joins and actual camera cuts without restarting their onset. Untimed events receive estimated timing for review. A chunk boundary does not itself request a camera cut. Two nominal 15-second chunks deliver **29.25 seconds**, so an explicit event ending at 30 seconds requires another chunk or revised timing. The app reports that conflict before generation instead of shortening the event. Recognized numeric source cues remain protected; when intentionally changing one in editing instructions, identify both its old and new times. Dialogue spanning a join needs separately timed exact-word segments; it is never mechanically duplicated or cut in half.

Timeline shows overlapping cues, such as a line spoken during an action, as separate bars that can each be retimed, and flags a cue with invalid timing for correction. A shot with a missing heading, invalid cuts or unclosed dialogue shows read-only cards with the original cues and full action text; fix the listed issue or generate again to make it editable. Opening Timeline, no-op Apply and Discard preserve the script. Actions omitted by the model cannot be recovered by the editor, so continue reviewing story coverage and meaning.

To use the result:

1. Copy **shared_continuity** into the matching input of **H3 Storyboard Director · Isolated Prompts & Timeline**. If the output is empty, leave that node input empty.
2. Copy **script** into the node's **script** input. Do not prepend the shared text or a `[shared]` section; the node adds shared continuity to each isolated chunk itself.
3. Set the node's **seconds_per_chunk** and **chunk_count** to the values used in Prompt Studio.
4. Connect images in matching global reference order, and configure any separate Storyboard Image anchors in ComfyUI.

The timing report stays outside both copied outputs. Editing either box invalidates the previous check; **Check format** checks them together. Both outputs survive failed generation and mode changes. Event times inside each chunk are local to its sampled clip, accounting for discarded overlap. Check pose, camera, dialogue, and action continuity across joins before generating video.

## Optional audio transcription

Install **whisper.cpp** and a compatible model separately on the computer hosting Prompt Studio. Set these environment variables before starting the server:

| Variable | Value |
| --- | --- |
| `H3_WHISPER_CLI` | Absolute path to `whisper-cli` (`whisper-cli.exe` on Windows). |
| `H3_WHISPER_MODEL` | Absolute path to a compatible model file, such as `ggml-tiny.bin`. |

The browser prepares audio, so the browser workflow does not require FFmpeg on the server. Transcription runs locally on the CPU; temporary audio and transcript files are deleted after success or failure. Without this optional runtime, you can still enter audio descriptions manually and use other features. Whisper binaries and models are not included in this repository.

## Connection, privacy, and hosting

Ollama receives requests directly at the selected local or LAN endpoint, without a cloud API charge. OpenAI, Anthropic, and OpenRouter receive rewrite requests only when explicitly selected. Automatic media analysis remains Ollama-only. Save project and Save a copy persist your scene and references locally in this browser using IndexedDB. Exported project files contain those same details and original media. Project saves exclude credentials and AI connection settings; server settings contain only non-secret references to separately saved keys. OpenAI Responses requests set store:false. The selected provider has its own processing and retention behavior.

Ollama requests explicitly disable thinking. A complete draft with structural errors may receive **one** format correction from the same local model within a shared 30-minute generation deadline. The app keeps the first complete draft if correction fails or does not reduce errors without introducing new ones. A storyboard field or subject/reference correction consumes that follow-up allowance, so it cannot trigger another correction call. Failed, incomplete, or length-limited initial generations are not automatically retried. Cloud providers can receive the same focused storyboard field/subject patch within their existing budget. The UI preserves your draft and previous result when a request fails.

| Environment variable | Default or purpose |
| --- | --- |
| `H3_PROVIDER` | `ollama`; alternatively `lmstudio`, `openai`, `anthropic`, or `openrouter`. |
| `H3_OLLAMA_URL` | `http://127.0.0.1:11434`. |
| `H3_OLLAMA_MODEL` | `qwen3.5:latest`. |
| `H3_REWRITE_MODEL` | OpenRouter model, initially `google/gemini-2.5-flash`. |
| `OPENROUTER_API_KEY` | Optional server-side OpenRouter credential; a key saved in the UI takes precedence. |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | Optional server-side credentials; a key explicitly saved in the UI takes precedence. |
| `H3_OPENAI_MODEL` / `H3_ANTHROPIC_MODEL` | Initial cloud model IDs before a connection is saved; refresh the API list to choose an available model. |
| `H3_LMSTUDIO_URL` / `H3_LMSTUDIO_MODEL` | Initial LM Studio node (default `http://127.0.0.1:1234`) and optional model ID. |
| `LMSTUDIO_API_KEY` | Optional token for the node configured by `H3_LMSTUDIO_URL`; not sent to other node addresses. |
| `H3_CREDENTIALS_DIR` | Private directory for saved provider keys and LM Studio node tokens. Keep outside synced/public source folders. |
| `H3_SETTINGS_PATH` | Persistent connection JSON; defaults to `.runtime/settings.json`. |
| `H3_PORT` | `17943`. |
| `H3_BIND_HOST` | `127.0.0.1`, for access from the host computer only. |
| `H3_ALLOWED_HOSTS` | Comma-separated allowed hostnames or IPv4 addresses, without ports; required when binding beyond loopback. |
| `H3_HOST_LABEL` | Display label for the app host; defaults to `this computer`. |

For a trusted LAN deployment, configure the bind address and actual hostnames your browser will use. For example, if your network resolves `promptstudio.local` to the app host:

```powershell
$env:H3_BIND_HOST = '0.0.0.0'
$env:H3_ALLOWED_HOSTS = 'promptstudio.local'
$env:H3_HOST_LABEL = 'shared server'
$env:H3_OLLAMA_URL = 'http://ollama.local:11434'
npm start
```

Open `http://promptstudio.local:17943`. This example does not create DNS records or enable firewall access. The server checks Host and Origin and is intended for loopback or trusted private networks; it does not provide public-user authentication. Keep credentials and deployment-specific settings outside version control. Saved connection settings override environment defaults; restart after changing environment configuration.

## Official guides and provenance

The formatter is grounded in MiniMax's [base and keyframe prompt guide](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md) and [full-reference prompt guide](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md), retrieved **October 22, 2026**, at revision `42ed227ee7df40d41602854ae760620d6eb651fe`. [`guides/sources.json`](guides/sources.json) records pinned source URLs and SHA-256 hashes.

The public repository links to the guides and records their provenance; it does not bundle the complete third-party guide text or supplementary user documents. Optional locally retained guide snapshots are not required to start or use the app. Compact instructions for each selected mode are implemented in the formatter.

Base modes use three core fields plus applicable frame-alignment instructions; full reference uses six fields. The formatter preserves official reference notation, shot structure, dialogue tags, and separate soundscape/music sections. The official guides take precedence over supplementary notes. Structural checks cannot guarantee semantic fidelity, exact action timing, reference appearance, or generated video quality.

## Command line

Use a plain text file for the defaults:

```sh
node cli.mjs brief.txt prompt-output.txt
```

Or use a JSON job to choose settings:

```json
{
  "prompt": "A clay robot carefully waters a tiny sunflower. One continuous shot, no music.",
  "outputFormat": "h3",
  "mode": "t2v",
  "duration": 5,
  "timing": "cued",
  "creativity": "faithful",
  "audio": "natural",
  "music": "none"
}
```

Run `node cli.mjs job.json prompt-output.txt`. Set `"timing": "natural"` to avoid added estimated cues for ordinary H3 output.

Set `"creativity": "fluff"` for the two-pass descriptive expansion in either ordinary H3 or storyboard jobs. The other choices are `"faithful"` (default) and `"enrich"`.

For named voices, add a `characterVoices` array to either kind of JSON job:

```json
"characterVoices": [
  { "name": "Mira", "presetId": "nora" },
  { "name": "Kai", "presetId": "theo", "description": "Adult male voice with a warm baritone, crisp diction, and brisk conversational pacing." }
]
```

The server fills the preset description when `description` is omitted. Preset IDs and the complete catalog are in [`voices.mjs`](voices.mjs). Names must be unique and match the characters in the brief; speaker numbering follows actual vocal order, not array order.

A storyboard job uses the same structured Picture cards as the UI:

```json
{
  "prompt": "The robot from Picture 1 tends its sunflower: it enters, kneels, waters the soil, then sits beside the plant. Keep the camera continuous and use no music.",
  "outputFormat": "storyboard",
  "mode": "reference",
  "timing": "cued",
  "storyboard": { "secondsPerChunk": 10, "chunkCount": 4 },
  "assets": [
    { "id": "robot", "type": "picture", "description": "Robot appearance only; ignore the background and pose." }
  ],
  "music": "none"
}
```

Run `node cli.mjs storyboard-job.json storyboard-script.txt`. Storyboard mode forces full reference and derives duration from its chunk settings. For compatibility, the CLI still exports one combined script containing `[shared]`; paste this combined CLI file into `script` and leave the node's `shared_continuity` empty. The browser provides the separate inputs described above. The rewrite API retains combined `text` and additionally returns `storyboardInputs: { shared_continuity, script }`; the validation API accepts that same pair for storyboard requests.

The CLI uses the same saved AI connection. Omit the output filename to print the result. Existing output files are refused before inference. Exit code `0` means success, `1` means failure, and `2` means output was produced but structural errors require attention. Asset IDs must be unique; numbering follows order within each type. Legacy `referenceNotes` text is supported when `assets` is omitted. The browser's reference-renumbering review gate does not run in CLI jobs, so review numbered mentions yourself.

## Development

Read [`PROJECT_NOTES.md`](PROJECT_NOTES.md) before editing, and `LOCAL_NOTES.md` if present for private deployment context. Run `npm test` for synthetic behavioral checks; tests do not contact a real model. See the project notes for component responsibilities and the Storyboard Director timing contract. Personal deployment scripts, runtime data, credentials, and local validation artifacts are excluded from the public repository.
