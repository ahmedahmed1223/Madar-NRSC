# OGraf live output and station settings

> Implement after the editorial preview and frozen package gates. The first test is on a dedicated receiver and test layer, never on an existing air path.

## Decision

Extend **إعدادات النظام → إدارة الجرافيك** with a separate **إعدادات الإخراج** section within the selected station. Keep the existing graphics bridge URL, identity, and secret handling. Reuse the station selector, form guard, confirmation, audit and status components from `src/views/CgSettingsView.tsx` and `src/server/cgBridgeRouter.ts`. Do not create a second administration page or duplicate credentials. Retain the current urgent, ticker and bulletin paths without migration or changes to permissions. A preview action never operates output, even for a user who can take to air.

The current `cgBridgeContract.ts` recognizes urgent, existing bulletin and ticker operations. The 8.8 local player is preview-only. Neither proves a receiver accepts or renders an approved OGraf package. Do not advertise Cinegy, MagicSoft, NDI, SDI, SRT, or alpha support until the exact configured path proves it on a test receiver.

## Scope and sequence

1. **Receiver proof first.** Use a disposable off-air receiver and a fixed synthetic lower-third, on a separate test layer. Prove load, show and clear with a rendered frame, check transparency, Arabic shaping, font substitution, actual frame rate and duration. Check video, timing and fallback if the package has a video. Compare before/active/after frames and test reconnect. The interface should report no capability until this passes. No public incoming port or production URL in the fixture.
2. **Strict contract for an approved take.** Define a separate capability in the bridge contract rather than reusing a legacy urgent command or its authorization implicitly. Server prepares the exact approved material, template revision and package id. Bind prepared snapshots to the station, registered receiver and layer, accepting only a stable idempotency key for retries. A stale or unauthorized take is refused; overlapping stations cannot consume each other's commands. No renderer supplied by an editor runs in Madar's origin or shares the newsroom session. Use the existing protected secret handling with an independent device identity or scope as required by the selected receiver.
3. **Station settings after the adapter proves capability.** Fields: registered receiver and test/air layer, supported resolution and frame rate, alpha mode only when verified, last connection and last visible confirmation. Mode begins **disabled**. Enter **rehearsal** only for a registered test layer. Request **live** only for a verified output and a human with the relevant permission and explicit on-site activation. „اختبار الاتصال“ queries status/capabilities without routing. Changing receiver/layer invalidates previous test evidence. Keep active output until safe planned handover; never send a take on save or reconnect. Reuse the current Impeccable-compatible settings components; do not build an independent dashboard.
4. **Take/clear flow in the output view.** The operator sees station, receiver, layer, revision, preview and an explicit → take / clear control. Show states separately: prepared, command sent, receiver accepted, visible confirmed, clear confirmed, unknown. Only receiver evidence proves visibility; missing response is not success and blocks blind resend. If an offline continuation is supported, hold the already running complete approved package for the approved part of its schedule; no new take from stale cache and no automatic resume on reboot. Local clear remains available to the operator on the receiver, independent of the Madar network. Record the real operator and target for each confirmed action.
5. **Acceptance.** On the isolated receiver prove a complete show/clear cycle, duplicate take causing one transition only, timeout with no false confirmation, concurrent operator and wrong-station refusal, network loss during staging retaining the previous complete bundle, and no changes to the existing urgent/ticker paths. Run the actual Windows/receiver test before claiming live readiness. Production release does not itself route or enable output.

## First integration target

Use the already registered station bridge *if its paired receiver advertises and demonstrates the dedicated OGraf capability*. If that capability is absent, implement an isolated station sidecar instead of sending commands to unknown legacy endpoints. Do not bind specific network transports in the UI before that choice has physical acceptance evidence.

## Software rehearsal evidence, 2026-12-20

The browser receiver loaded a freshly certified synthetic OGraf rectangle (not a legacy Madar template) under Chromium with networking blocked. Package SHA-256 `c07ad2b5db6b26b36349cb2ac665268067c68412eb7d606a0ee0aec1243490d8`. Its 1920×1080 transparent frame contained 0 non-transparent pixels before take, 40,000 after take, and 0 after clear. The before/after PNGs matched exactly. Commands returned 200 and the browser attempted no external requests. Negative control: the earlier rectangle left visible graphics despite identical successful command responses, since it had constant opacity; only explicit 0→1→0 in the independent opacity track produced the expected frames. Code and physical acceptance must distinguish an acknowledgement from observed output. This is a software receiver only, with no Madar bridge route, hardware, on-air connection, Arabic typography acceptance or frame-rate measurement.

### Reconnect and composite acceptance
On an isolated station receiver, deliver take but lose the reply, change the operator or restart Madar, and reconcile the receiver and layer before permitting a new take. Confirmation is receiver/layer scoped; the authenticated operator is still recorded separately. Deliver a local clear while Madar is disconnected, then prove reconnection leaves the layer clear and the original command ID produces at most one transition. A legacy bridge JPEG capture cannot measure channel alpha. If raw alpha is unavailable, capture before/active/clear over two contrasting test backgrounds in the same chain and verify the Arabic graphic, its edges, timing, and the unchanged outside area. Record that as compositing evidence, not raw alpha or an on-air test.

### Second isolated receiver rehearsal: bound Arabic text (2026-12-20)

An upstream-certified synthetic package with two actual text bindings (required guest,
optional role) rendered «مريم أمين», «سليم نادر», and template default «نص القالب»
distinctly in an offline 1920×1080 Chromium receiver. An omitted role in a partial
update retained the first item's role pixels exactly; an explicit empty role
removed its pixels without changing the second guest's pixels. Use a fresh data
snapshot or a fresh renderer instance for each item; missing optional fields must
not inherit values from the previously displayed item.

With this intentionally static package, 12,727 visible pixels were already
present after load and before Take. A later Stop result of 200 left 8,260 visible
pixels. Disposing and removing the element left zero. The receiver must own
visibility independently of template actions: stage hidden, only reveal after
explicit authorized Take, and physically hide on Clear even if the renderer or
network cannot acknowledge it. Treat visual change as the evidence, not 200.
Use a visible post-entry frame for the approval poster, distinct from a preview
of the edited values. This rehearsal did not exercise an animated Arabic entry,
a station or Windows receiver, or any production signal.
