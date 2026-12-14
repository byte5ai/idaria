# Design

The admin UI ([byte5ai/idaria-admin](https://github.com/byte5ai/idaria-admin), ADR 0364) has its
own design ("Licht"): one token source, `design/tokens.json`, generates `src/app/tokens.css` with flat
role names; day and night are forced with `data-theme`, and the light temperature follows the page
path. The rules are in [WUI-4](areas/web-ui.md#wui-4).

Lume, the earlier visual language (three accent palettes, Petrol, Atelier and Lagoon, specified in
[byte5ai/idaria-ui](https://github.com/byte5ai/idaria-ui) under `docs/visual-spec.md`), is no longer
the admin UI's design. What remains of it here is a frozen copy of its tokens as the kernel's fallback
for the stylesheet plugin UIs link (`kernel/assets/plugin-ui/src/`, ADR 0066 and ADR 0364,
[BLD-10](areas/builder.md#bld-10)), and the kernel's `ui-prefs` route still stores a `palette` the UI
maps for plugin frames only.
