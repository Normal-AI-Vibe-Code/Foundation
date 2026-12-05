# Fonts kept in the repo

`TwemojiCountryFlags.woff2` — country and subdivision flags as a colour vector font (COLR), from
`country-flag-emoji-polyfill` 0.1.10 (TalkJS, MIT). Windows has no flag emoji, so 🇯🇵 showed as the letters "JP";
`tokens.css` puts it at the front of every type stack as *Foundation Flags*, limited to the flag code points, so it
is fetched only when a flag is on the page and every other character keeps its own font.

The flag art is from [Twemoji](https://github.com/twitter/twemoji), © Twitter, Inc and other contributors,
used under [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/).
