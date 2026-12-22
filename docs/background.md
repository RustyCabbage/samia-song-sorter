# How the background is chosen

An explainer of the ideas and the maths. The full rules are in `docs/how-it-works.md` (Shape, Themes, Text contrast); update both when they change.

The background's colours come from the album cover. They are then made lighter or darker, only as far as needed, so the text stays readable on all of them.

## The process

Steps 1 to 4 run once, when a list is added or its colours are redone. Steps 5 and 6 run in the visitor's browser.

1. **Read.** The cover is read as 8 × 8 pixel squares, and each square's average colour is kept.
2. **Group.** K-means sorts those averages into up to 6 groups of similar colours.
3. **Merge.** Groups that are nearly the same colour are combined.
4. **Assign.** Each job gets a colour: page, text, button and four moving circles. The result is saved with the list.
5. **Adjust.** The page and circles get lighter or darker until the text reads on them and on their mixes.
6. **Draw.** The circles are painted over the page colour and drift slowly, with a fine grain on top.

## What is on screen

The background is one flat page colour with four big, soft-edged circles of colour on top. They don't look like circles because they are huge and run off the screen. The site's title and the "source" link sit directly on this background.

On *Lover*, the flat pink at the top right is the page colour. The lavender, stronger pink, peach and blue areas are the four circles. Each outline marks where that circle has faded out completely.

![The Lover background with its four circles outlined and labelled](images/background-circles.jpg)

## Reading the cover

A cover about 300 pixels wide gives about 1,400 squares of 8 × 8 pixels. A JPEG already stores each square's average colour, so these are quick to read.

Averaging is harmless when the pixels are already alike, which neighbours usually are. On a cover that is half red and half blue, only the squares on the dividing line turn purple. It goes wrong on very fine patterns: a red and blue checkerboard of single pixels would read as purple.

## Grouping the colours

Two simpler methods fail:

- **Averaging the whole cover** gives a colour that may not be on it. Red and blue give purple.
- **Counting exact colours** favours flat areas. A small black logo can beat a large blue sky, because the sky is spread over many slightly different blues.

K-means avoids both by grouping similar colours:

1. Sort the squares from dark to light and take 6 evenly spaced ones as starting centres. Nothing is random, so the same cover always gives the same result.
2. Put every square with its nearest centre.
3. Move each centre to the average of its squares.
4. Repeat steps 2 and 3 for 20 rounds.

**Then merge.** Groups less than 12 apart are combined, their shares are added, and the new colour is an average weighted by size. For example, blue 200 at 30% and blue 210 at 10% become blue 202.5 at 40%. Without this step, a blue sky split three ways could lose the page to a smaller red area.

Distance here is the straight-line distance between two colours' R, G and B values:

```math
d = \sqrt{(R_1 - R_2)^2 + (G_1 - G_2)^2 + (B_1 - B_2)^2}
```

## Which colour does which job

| Job | Rule | If nothing fits |
|---|---|---|
| Page | The biggest group | |
| Text | The **biggest** group with contrast 7 or more on the page (not the one with the highest contrast) | Near-white or near-black with a slight tint of the page |
| Button | The highest button score, among groups at least 50 from the page | Any other group; on a one-colour cover, a mix of page and text |
| Circles | The 4 biggest groups at least 28 from the page and from each other | The remaining groups, then mixes of button and page |

One colour can do two jobs. On *Lover*, the button and one circle both come from the cover's blue.

The button score mostly rewards colourfulness, so a small bright accent beats a large grey area:

```math
\text{score} = \text{colourfulness} + 0.15\sqrt{\text{share}} + 0.002 \times \text{distance from page}
```

Colourfulness is the biggest of R, G and B minus the smallest, divided by 255. Any grey scores 0, because its three values are equal.

Text has to reach only 4.5 to be readable. The code does not say why it asks for 7 here. A likely reason is that stronger text lets the circles stay closer to the cover's real colours.

### Worked example

This made-up palette was run through `themeFromPalette` in `scripts/cover-theme.mjs`.

| Colour | Share | Colourfulness | Contrast with page | Distance from page | Job |
|---|---|---|---|---|---|
| Pale grey `#D9D6D0` | 50% | 0.04 | | | Page |
| Sage green `#8FA58A` | 22% | 0.11 | 1.8 | 113 | Circle |
| Brown `#6B5646` | 12% | 0.15 | 4.8 | 218 | Circle |
| Off-white `#E6E3DD` | 10% | 0.04 | 1.1 | 23 | Circle, only to fill the fourth place |
| Hot pink `#E0307A` | 6% | 0.69 | 3.0 | 187 | Button and circle |

No colour reaches 7, so the text is a near-black, `#1A1A19`.

## Measuring readability

Readability is a contrast ratio between two brightness numbers, worked out in three steps.

**1. Turn each channel into light.** Hex values are not proportional to light, so each one (0 to 1) is raised to a power of about 2.2. Halfway up the scale gives only about 0.22 of full light.

**2. Weight the channels.** Eyes are most sensitive to green and least to blue. The result runs from 0 (black) to 1 (white).

```math
Y = 0.21R + 0.72G + 0.07B
```

**3. Compare the two.** The 0.05 stands for light reflected off the screen, and it avoids dividing by 0.

```math
\text{contrast} = \frac{Y_{\text{lighter}} + 0.05}{Y_{\text{darker}} + 0.05}
```

The ratio runs from 1 to 21, and text needs at least 4.5. A ratio works where subtraction doesn't: both pairs below are 0.2 apart in brightness.

- **Pair A:** black on mid grey is 0.25 / 0.05 = 5, which passes.
- **Pair B:** light grey on white is 1.05 / 0.85 = 1.24, which fails.

![Pair A, black text on mid grey, beside Pair B, light grey text on white](images/background-contrast-pairs.jpg)

## Adjusting colours that fail

The text colour stays fixed. The page and circles change lightness 1% at a time until they pass, and keep their hue and saturation. Both directions are tried, and the smaller change wins.

Passing alone is not enough, because colours mix on screen. Circles overlap, and each circle's soft edge is a mix with the page. The code checks every pair, page included, mixed at 25%, 50% and 75%. If any mix is under 4.5, the circles' target rises by 0.2 and they are adjusted again. If other text on the cards still fails, the page is raised too.

In the picture below, A is pure circle, C is pure page, and B is about half of each.

![One red circle on a cream page, solid in the middle and fading outward, with points A, B and C](images/background-one-circle.jpg)

A mix never gives off more light than the average of its two colours, and usually gives off less, because of the 2.2 power. That makes overlaps a risk for dark text only:

- **Dark text:** a red at 4.7 and a green at 4.9 mix to a brown at 3.2, which fails.
- **White text:** if both circles pass, their mix passes too.

![Black text on red, on the brown mix and on green, with contrast scores](images/background-mix.jpg)

## Drawing and moving

The circles are drawn on a canvas 1/8 of the screen's width and height, so it has 1/64 of the pixels. The browser stretches it to fill the screen. That looks fine because the circles have no sharp edges. Text or fine detail drawn this way would turn into blurry smudges.

- **Circle shape:** solid to 30% of the way out, then fading to nothing at 72%.
- **Speed:** 15 frames a second. Each circle takes 38 to 54 seconds to drift along its path, so the steps are too small to see.
- **Grain:** a separate full-size layer, because small specks would smudge. The specks never change, but the browser blends them over the circles again on every frame. On 2026-12-09 that was measured at about half of the remaining drawing cost.
- **Phones (600 pixels wide or less):** three circles, 60 seconds each.
- **Reduced motion:** the circles stay still if the visitor's device asks for less motion.

The first version redrew four screen-sized circles 60 times a second, which made the dropdowns lag. The small canvas cut the drawing work on desktop from 3.95 to 1.63 seconds in every 4 (PR 30).

## Numbers to look up

| Number | What it's for |
|---|---|
| 4.5 | Lowest contrast for text on anything behind it |
| 4.7 | Contrast the circles aim for at first |
| 7 | Contrast a cover colour needs to become the text |
| 2 | Lowest contrast between button and page |
| 12 | Groups closer than this are merged |
| 28 | Closest a circle's colour can be to the page or another circle, if there is a choice |
| 50 | Closest a button colour can be to the page, if there is a choice |
| 6 and 20 | K-means groups and rounds |

## Where the code lives

| Step | File | When it runs |
|---|---|---|
| Read | [`scripts/jpeg-thumb.mjs`](../scripts/jpeg-thumb.mjs) | When a list is added |
| Group, merge, assign | [`scripts/cover-theme.mjs`](../scripts/cover-theme.mjs) | When a list is added |
| Saved colours | `artist_data.json`, under `themes` | |
| Adjust | [`MeshColors.js`](../MeshColors.js) | In the browser, when a list is picked |
| Set the page's colours | `applyTheme` in [`interface.js`](../interface.js) | In the browser, when a list is picked |
| Draw and move | [`Backdrop.js`](../Backdrop.js) | In the browser, 15 times a second |
| Grain, and a fallback if the canvas fails | [`styles/backdrop.css`](../styles/backdrop.css) | In the browser |

Colours can also be changed by hand on the add page (`docs/add-page.md`). In the code, the circles are called `meshColors` or fields.
