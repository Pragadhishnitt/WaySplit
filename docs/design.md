# Five patterns from the reference study

1. [Burn the Chat](https://www.burnthechat.com/) makes a countdown into a physical object. [OpenUI](https://www.openui.com/) gives a single statement room to breathe. Give the trip one visual signature, an illuminated route that runs all the way to its destination.
2. [Cozytopia](https://cozytopia.app/) uses a paper surface and a room to establish place before interaction. [Rumpus](https://github.com/xjuandev/rumpus) describes a persistent game board. Keep the geography in sight when decisions change.
3. [Data Chat](https://openui-data-chat.vercel.app/) offers concrete questions. [morph](https://morph-lovat-three.vercel.app/) previews the outputs beside the input. Let each trip example show its shape and take a single tap.
4. [Plain Screens](https://plain-screens.pages.dev/) gives the next action the strongest contrast. [Hot Mic](https://hot-mic-virid.vercel.app/) separates the stage and its controls. Put the decisions beside the route and keep actions within thumb reach.
5. [Bounty Radar](https://github.com/yasmeera/bounty-radar-openui) describes a verdict before the checklist. Lead with arrival and cost, then show why a later leg changed at the point of impact.

Cozytopia, Hot Mic, Plain Screens, Data Chat, morph and sponsor pages were opened in Chrome. Rumpus and Bounty Radar observations are from their repositories. X did not serve either profile, so no design claims here rely on Kolmi or the pinned clips.

## Review and revisions

The [reference contact sheet](references.jpg) shows the sponsor pages and community carousel, Data Chat, morph, Cozytopia, Hot Mic and Plain Screens.

**First pass.** The map made the route recognizable, but the phone crop placed the destination under the headline. A zero-height wrapper around the renderer concealed the desktop cockpit. After correcting the wrapper, I anchored labels alongside pins, enlarged the usable map area, and reserved separate map and sheet positions during the stream.

**Second pass.** The always-visible optimization buttons pushed the travel choices too far down. An early Quick picks float still squeezed the first ticket, and scrolling to a lever pulled the action bar off the bottom. I moved the controls into a positioned disclosure, confined scrolling to the sheet body and reduced the height of the initial map. The patch now leads with its effect and puts the statement diff behind a disclosure. Typical traffic and missed deadlines have distinct labels.

**Tradeoffs.** The 390 px overview still requires a swipe or expanding the sheet to see all modes. The compact code drawer covers the map on phones. The local map prioritizes the route and place labels. Use Street map online for detailed navigation.

## Playwright captures

Chromium at 390 × 844 and 1440 × 900. The saved replay was disconnected after local page assets loaded. The error case forces a failed compose request. The no-live-data, car-free, one-leg and light captures replay actual model output through the app with the live endpoint returning HTTP 503. These captures exercise failure handling and do not certify a traffic feed.

| State | Phone | Desktop |
|---|---|---|
| landing | [390](screenshots/390-landing.png) | [1440](screenshots/1440-landing.png) |
| streaming | [390](screenshots/390-streaming.png) | [1440](screenshots/1440-streaming.png) |
| full | [390](screenshots/390-full.png) | [1440](screenshots/1440-full.png) |
| program | [390](screenshots/390-program.png) | [1440](screenshots/1440-program.png) |
| ripple | [390](screenshots/390-ripple.png) | [1440](screenshots/1440-ripple.png) |
| blocked | [390](screenshots/390-blocked.png) | [1440](screenshots/1440-blocked.png) |
| patch | [390](screenshots/390-patch.png) | [1440](screenshots/1440-patch.png) |
| applied | [390](screenshots/390-applied.png) | [1440](screenshots/1440-applied.png) |
| one-leg | [390](screenshots/390-one-leg.png) | [1440](screenshots/1440-one-leg.png) |
| car-free | [390](screenshots/390-car-free.png) | [1440](screenshots/1440-car-free.png) |
| error | [390](screenshots/390-error.png) | [1440](screenshots/1440-error.png) |
| no-live-data | [390](screenshots/390-no-live-data.png) | [1440](screenshots/1440-no-live-data.png) |
| light | [390](screenshots/390-light.png) | [1440](screenshots/1440-light.png) |
