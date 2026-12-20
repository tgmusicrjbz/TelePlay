# UI rules

These rules apply to the current web UI and to upcoming waves. Keep the existing dark theme, palette, fonts, corner radius, and Tailwind patterns. Scope desktop-only changes with `md:` or `lg:`.

- **Primary accent.** Reserve solid primary accent fills for primary CTAs such as `افزودن به کمد`, `ذخیره`, `شروع تبدیل`, and `دادن دسترسی`. Use a translucent tint from the current theme for selected tabs, segmented controls, and secondary toggles.
- **Terminology.** Use `کشو` and `ربات` in Persian UI copy. Do not use `پوشه` or `بات`.
- **Icons.** Use the app's outline icons in place of native colored emojis used as controls or UI indicators. Use vertical three dots (`⋮`) for overflow menus and down (`v`) when an accordion is closed, up (`^`) when it is open.
- **Selection controls.** Use square checkboxes (`□`) for multi-select lists. Radio circles (`○`) are for single-choice groups.
- **RTL and BiDi.** Anchor titles, filenames, usernames, and IDs on the right in their RTL container. Use `text-start` on an RTL container or `text-right` on text that can change direction. Isolate `@usernames`, URLs, and numeric IDs like `-100…` in inline blocks with `dir="ltr"` so punctuation stays with the value.
- **Localization.** Use Persian digits (`۰–۹`) in counters, percentages, durations, and numeric labels in Persian copy. Keep copyable identifiers in their original form. Separate a Persian date and time with ` • `.
- **Destructive actions.** Distinguish delete, revoke, and disable actions with red text or borders on hover or a subtle red surface. Group them at the bottom of menus after a divider.
