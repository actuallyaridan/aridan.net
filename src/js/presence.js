/* The "what I'm doing right now" card on the home page. */
(() => {
  "use strict";

  if (!document.querySelector(".presenceWrapper")) return;

  const HIGH_RES = 512;
  const UPGRADE_RES = 1024;

  // Apple covers can be asked for at any size, so the card gets one that is
  // just enough for its 96px at 3x and nothing bigger. The same size as
  // ART_SIZE in lyrics.js, so the lyrics panel reuses this download.
  const APPLE_RES = 300;
  const LOADER_MS = 500;
  const REFRESH_TIMEOUT_MS = 10000;

  // Lanyard's numbering for an activity's "type", as in presenceClient.js.
  const LISTENING = 2;

  // What Discord sends as an activity's "platform" when it is a console, and
  // how that console's game is shown: in its case. Anything else - a
  // computer, a phone - gets no case.
  //
  // `badge` is the store's own badge, the way Apple Music's is, and only
  // ever the official one: Microsoft has one, Sony doesn't, so a PlayStation
  // game goes without. There is no store id to go on, so it links to a
  // search for the game's name.
  const PLAYSTATION = {
    caseClass: "playstation",
    logo: ["fa-brands", "fa-playstation"],
    badge: null,
  };

  const XBOX = {
    caseClass: "xbox",
    logo: ["fa-brands", "fa-xbox"],
    badge: {
      image: "/assets/media/icons/getItFromMicrosoft.svg",
      alt: "Get it from Microsoft",
      url: (name) => "https://apps.microsoft.com/search?query=" + encodeURIComponent(name),
    },
  };

  const CONSOLES = new Map([
    ["ps5", PLAYSTATION],
    ["ps4", PLAYSTATION],
    ["xbox", XBOX],
  ]);

  const CARD_MS = 320;
  const CARD_EASE = "cubic-bezier(.2,.7,.3,1)";

  // How deep the fade at either side of the strip gets, at most - see
  // updateStripFades(). The same as Recently played's.
  const STRIP_FADE_PX = 32;

  // Opening and closing the whole card, and the page below making way for it.
  const SLIDE_MS = 380;
  const SLIDE_EASE = "cubic-bezier(.25,.8,.3,1)";

  // The card is uncovered from the top down. Only top and bottom are cut:
  // the strip's arrows sit outside its sides, 52px out, and would otherwise
  // be cut off until the slide was over.
  const CLIP_OPEN = "inset(0 -60px)";
  const CLIP_CLOSED = "inset(0 -60px 100% -60px)";

  // "3 minutes ago" only changes once a minute, so it is redrawn that often
  // rather than on the per-second ticker, which is off while nothing plays.
  const AGO_REFRESH_MS = 60000;

  // Biggest first: the first unit the time fits at least one of is the one
  // it is told in.
  const AGO_UNITS = [
    { unit: "year", seconds: 365 * 24 * 60 * 60 },
    { unit: "month", seconds: 30 * 24 * 60 * 60 },
    { unit: "week", seconds: 7 * 24 * 60 * 60 },
    { unit: "day", seconds: 24 * 60 * 60 },
    { unit: "hour", seconds: 60 * 60 },
    { unit: "minute", seconds: 60 },
  ];

  function byId(id) {
    if (!id) return null;
    return document.getElementById(id);
  }

  const els = {
    loading: byId("loading"),
    error: byId("errorMessage"),
    errorText: byId("errorMessageText"),
    content: byId("loadedPresence"),
    presenceCard: byId("presenceCard"),

    amCard: byId("amActivity"),
    otherTemplate: byId("otherActivityTemplate"),

    amActivityLogoLarge: byId("amActivityLogoLarge"),
    amActivityName: byId("amActivityName"),
    amActivityState: byId("amActivityState"),
    amActivityDetails: byId("amActivityDetails"),
    amLastPlayedAgo: byId("amLastPlayedAgo"),

    amProgressBar: byId("amProgressBar"),
    amProgressTrack: byId("amProgressTrack"),

    appleLink: byId("apple-link"),

    refresh: byId("presenceRefresh"),

    scroller: byId("activityScroller"),
    recentBtn: byId("recentBtn"),
    strip: byId("activityStrip"),
    scrollPrev: byId("activityScrollPrev"),
    scrollNext: byId("activityScrollNext"),
  };

  let presence = null;
  let tickTimer = 0;
  let loaderTimer = null;
  let refreshTimer = null;
  let upgradeArt = prefEnabled("upgradeArtwork");
  let lastTrackKey = "";
  let lastAppleHref = "";
  let lastAppleTrack = null;
  let firstAnswerSeen = false;

  // When the last song stopped, while the music card is showing it. 0 the
  // rest of the time.
  let lastPlayedAt = 0;
  let agoTimer = 0;

  // Whether the card is open, or on its way open. The showActivity class
  // cannot say: it stays on while the card is closing, so it is still drawn.
  let cardOpen = false;
  let slideAnimations = [];
  let slideCleanup = null;

  // How many cards are still sliding or coming into focus after a change -
  // see animateActivityChange(). The strip's arrows wait for these.
  let cardsMoving = 0;

  // Where an arrow sent the strip, while it is still on its way there - see
  // scrollByActivity(). The arrows go by this rather than where the strip
  // has got to, so one that will have nothing left to scroll to fades out
  // as soon as it's pressed, not once the scroll has finished.
  let stripHeading = null;
  let stripHeadingTimer = 0;

  // One card per program besides the music, by key - see cardKeys(). Each is
  // { el, parts }, parts being the elements in it that get written to.
  let otherCards = new Map();

  // When this page first saw each program, by key, for the ones that do not
  // say when they were opened - see openedAt().
  const firstSeen = new Map();

  // The music card's own progress bar. It has no clock or live bar, unlike
  // the other cards, so those are null and skipped. The bar stays put with no
  // end to count to, just empty.
  const amParts = {
    track: els.amProgressTrack,
    bar: els.amProgressBar,
    live: null,
    hidesUntimed: false,
    clock: null,
    verb: null,
  };

  // What hovering a couple of artists' names gets - see initArtistEggs().
  const LORDE_GIF = "/assets/uploads/images/iamlorde.webp";
  const LORDE_LINE = "I am Lorde, ya ya ya";

  // Taylor Swift's lucky number.
  const TAYLOR_LINE = "13";

  let artistBubble = null;

  function log(...parts) {
    debug.log(...parts);
  }

  function warn(...parts) {
    debug.warn(...parts);
  }

  els.amCard?.classList.add("activity");

  // The load-time entrance is a one-off: once it has played, the card goes
  // back to its usual slide so closing it later still animates.
  els.content?.addEventListener("animationend", (e) => {
    if (e.animationName !== "presence-focus-in") return;
    els.content.classList.remove("revealing");
  });

  initAccessibility();
  labelCardCorners();
  initStripNav();
  initArtistEggs();
  syncRefreshButton();

  window.Presence.subscribe((data) => {
    presence = data;
    setRefreshBusy(false);
    updateUi();
    flashLoading();
  });

  window.addEventListener("settings:change", onSettingsChange);
  // settings.js registered its own listener first, so the reduce-motion class
  // is already up to date by the time this one runs.
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", onMotionChange);
  els.refresh?.addEventListener("click", onRefreshClick);
  window.i18n?.onChange(() => {
    applyAppleHref();
    labelCardCorners();

    for (const card of otherCards.values()) {
      translateCard(card);
    }

    if (lastPlayedAt) {
      setText(els.amActivityName, translate("Last played"));
      updateLastPlayedAgo();
    }

    if (lastAppleTrack) {
      refreshAppleMusicLink(
        lastAppleTrack.title,
        lastAppleTrack.artist,
        lastAppleTrack.album,
        lastAppleTrack.artworkURL
      );
    }
  });

  function onSettingsChange(e) {
    const { key, value } = e.detail || {};

    if (key === "upgradeArtwork") {
      upgradeArt = !!value;
      if (upgradeArt && presence) {
        artState.delete(els.amActivityLogoLarge);
        for (const card of otherCards.values()) {
          for (const img of card.parts.images) {
            artState.delete(img);
          }
        }
        updateUi();
      }
      return;
    }

    if (key === "hideExplicit") {
      if (presence) updateUi();
      return;
    }

    if (key === "reduceMotion") {
      onMotionChange();
      return;
    }

    if (key !== "autoUpdateActivity") return;
    syncRefreshButton();
    syncTicker();
  }

  // Restarts the climb so the cover swaps between still and animated straight
  // away. The token is bumped rather than the state deleted: a fresh state
  // starts its token over, so a climb still in flight could match it and go on
  // to load an animated rung after motion was turned off.
  function onMotionChange() {
    if (!presence) return;

    const covers = [els.amActivityLogoLarge];
    for (const card of otherCards.values()) {
      for (const img of card.parts.images) {
        covers.push(img);
      }
    }

    for (const el of covers) {
      const state = artState.get(el);
      if (!state) continue;

      state.token++;
      state.src = "";
    }

    updateUi();
  }

  function syncRefreshButton() {
    els.refresh?.classList.toggle("hide", window.Presence.autoUpdate);
  }

  function onRefreshClick() {
    if (window.Presence.autoUpdate) return;
    setRefreshBusy(true);
    window.Presence.refresh();
    refreshTimer = setTimeout(() => setRefreshBusy(false), REFRESH_TIMEOUT_MS);
  }

  function setRefreshBusy(busy) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
    if (!els.refresh) return;
    els.refresh.disabled = busy;
    els.refresh.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function initStripNav() {
    if (!els.strip) return;

    els.scrollPrev?.addEventListener("click", () => scrollByActivity(-1));
    els.scrollNext?.addEventListener("click", () => scrollByActivity(1));

    els.strip.addEventListener("scroll", updateStripNav, { passive: true });
    window.addEventListener("resize", updateStripNav);

    els.strip.querySelectorAll("img").forEach((img) =>
      img.addEventListener("load", updateStripNav)
    );
    updateStripNav();
  }

  function scrollByActivity(direction) {
    const stripLeft = els.strip.getBoundingClientRect().left;

    const stops = [];

    for (const card of els.strip.children) {
      if (!isVisible(card)) continue;

      const offset = card.getBoundingClientRect().left - stripLeft;
      const margin = parseFloat(getComputedStyle(card).marginLeft) || 0;
      const stop = els.strip.scrollLeft + offset - margin;

      stops.push(Math.max(0, Math.round(stop)));
    }

    // The 1px slack absorbs sub-pixel scroll positions, which would otherwise
    // make the current stop look like the "next" one and go nowhere.
    const here = els.strip.scrollLeft;
    let target;

    if (direction > 0) {
      target = stops.find((stop) => stop > here + 1);
      if (target === undefined) target = els.strip.scrollWidth;
    } else {
      const backwards = [...stops].reverse();
      target = backwards.find((stop) => stop < here - 1);
      if (target === undefined) target = 0;
    }

    let behavior = "smooth";
    if (reduceMotion()) behavior = "auto";

    const max = els.strip.scrollWidth - els.strip.clientWidth;
    stripHeading = clamp(target, 0, max);

    // A smooth scroll can be cut short - by a swipe, say - and never get
    // there, so this is only trusted for a little longer than one takes.
    clearTimeout(stripHeadingTimer);
    stripHeadingTimer = setTimeout(() => {
      stripHeading = null;
      updateStripNav();
    }, 1000);

    updateStripNav();
    els.strip.scrollTo({ left: target, behavior: behavior });
  }

  function updateStripNav() {
    if (!els.strip) return;

    // Not held back like the arrows below: the fades only paint, and a card
    // moving under one changes nothing about it.
    updateStripFades();

    // A card sliding to its new place is moved with a transform, and a moved
    // card counts as overflow in a scrolling strip. Measured now, the strip
    // looks too wide for a moment - and the arrow it shows for that stays,
    // since nothing measures again until a scroll. The last card to settle
    // measures instead.
    if (cardsMoving > 0) return;

    const max = els.strip.scrollWidth - els.strip.clientWidth;
    const overflowing = max > 1;

    // Where it's going, if an arrow sent it, until it arrives.
    let here = els.strip.scrollLeft;
    if (stripHeading !== null) {
      if (Math.abs(here - stripHeading) <= 1) {
        stripHeading = null;
      } else {
        here = stripHeading;
      }
    }

    const atStart = here <= 1;
    const atEnd = here >= max - 1;

    els.scrollPrev?.classList.toggle("hide", !overflowing || atStart);
    els.scrollNext?.classList.toggle("hide", !overflowing || atEnd);

    // Only focusable when there is something to scroll, so keyboard users are
    // not sent through a dead stop.
    if (overflowing) {
      els.strip.setAttribute("tabindex", "0");
    } else {
      els.strip.removeAttribute("tabindex");
    }

  }

  // The strip fades its cards out at a side with more past it, the way
  // Recently played fades its rows, so it's clear it scrolls. Each fade is
  // as deep as what is left that way, up to its full depth: it shrinks away
  // as the last card comes in, and is gone the moment the end is reached.
  // From where the strip really is, not where an arrow is sending it, so it
  // keeps pace with the cards.
  function updateStripFades() {
    const strip = els.strip;
    if (!strip) return;

    const max = strip.scrollWidth - strip.clientWidth;
    const here = strip.scrollLeft;

    // The 1px slack absorbs sub-pixel scroll positions, which would
    // otherwise leave a faint fade at an end the strip is already at.
    let left = Math.min(STRIP_FADE_PX, Math.max(0, here));
    if (left < 1) left = 0;

    let right = Math.min(STRIP_FADE_PX, Math.max(0, max - here));
    if (right < 1) right = 0;

    strip.style.setProperty("--strip-fade-left", left + "px");
    strip.style.setProperty("--strip-fade-right", right + "px");
  }

  function updateUi() {
    try {
      const activities = presence?.activities || [];
      const status = presence?.discord_status || "";

      updateActivityInfo(activities, status);

      const music = window.Presence.appleMusic(presence);
      if (music) updateProgressBar(music.timestamps, amParts);

      show(els.loading, false);
      // Empty but expanded, #loadedPresence still contributes its 12px top margin
      // and nudges the page down, so it only opens once there is actually an
      // activity card inside it.
      const last = window.Presence.lastPlayed(presence);
      showActivityCard(activities.length > 0 || !!last);
      show(els.error, false);

      updateStripNav();
      syncTicker();
    } catch (e) {
      handleError(e);
    }
  }

  function showActivityCard(yes) {
    const content = els.content;
    if (!content) return;

    // Only the very first answer counts as "on load". If nothing was playing
    // then, a later open is a change and slides like any other.
    const isFirst = !firstAnswerSeen;
    firstAnswerSeen = true;

    const root = document.documentElement;
    const roomHeld = root.classList.contains("presence-reserve");

    const wasOpen = cardOpen;
    cardOpen = !!yes;
    const changing = wasOpen !== cardOpen;

    // Letting go of the held room can move the page too, if the card came
    // back a different size or not at all, so that goes through the slide.
    const releasing = isFirst && roomHeld;
    if (!changing && !releasing) return;

    // Reduced motion never plays the focus animation, so animationend would
    // never come to take the class off again.
    if (cardOpen && isFirst && !reduceMotion()) {
      content.classList.add("revealing");
    }

    slideCard(() => {
      if (releasing) root.classList.remove("presence-reserve");
    }, changing, roomHeld);
  }

  // Opening or closing the card moves everything below it. Letting the layout
  // animate did that by laying the page out again on every frame at a
  // fractional offset, and the text, snapped to whole pixels each time, moved
  // in visible steps. FLIP instead: note where everything below is, apply the
  // new layout at once, then slide it all from the old place with
  // `translate`, which the compositor moves smoothly and lays nothing out.
  // The card itself is uncovered (or covered back up) with a clip, in step.
  function slideCard(alsoChange, changing, roomHeld) {
    const content = els.content;

    settleSlide();

    const animate = !reduceMotion() && !document.hidden;
    const followers = elementsBelow(els.presenceCard);

    let before = null;
    if (animate) before = followers.map(boxTop);

    alsoChange();

    if (changing && cardOpen) {
      content.classList.add("showActivity");

      // With the room held, the card is already where it will be, and coming
      // into focus is its entrance. Otherwise it is uncovered as the page
      // below makes way.
      if (animate && !roomHeld) {
        track(content.animate(
          [{ clipPath: CLIP_CLOSED }, { clipPath: CLIP_OPEN }],
          { duration: SLIDE_MS, easing: SLIDE_EASE }
        ));
      }
    }

    if (changing && !cardOpen) {
      if (!animate) {
        content.classList.remove("showActivity");
      } else {
        // The page below has to close up now, for the FLIP, but the card has
        // to stay on screen while it is covered back up. A negative bottom
        // margin as big as the card takes its room away without taking the
        // card away. The total is exactly what closed takes up, so swapping
        // one for the other afterwards moves nothing.
        const height = content.getBoundingClientRect().height;
        const marginTop = parseFloat(getComputedStyle(content).marginTop) || 0;
        content.style.marginBottom = -(height + marginTop) + "px";

        const closing = content.animate(
          [{ clipPath: CLIP_OPEN }, { clipPath: CLIP_CLOSED }],
          { duration: SLIDE_MS, easing: SLIDE_EASE, fill: "forwards" }
        );
        track(closing);

        slideCleanup = () => {
          content.style.marginBottom = "";
          content.classList.remove("showActivity");
        };
        closing.onfinish = settleSlide;
      }
    }

    if (!animate) return;

    // The Lyrics button shows or hides in this same presence update, but from
    // lyrics.js's handler, which runs after this one. A microtask waits until
    // every handler has had its turn, so its move is counted in too.
    queueMicrotask(() => {
      // How far the card's bottom edge travels while opening.
      let cardGrowth = 0;
      if (changing && cardOpen) {
        const marginTop = parseFloat(getComputedStyle(content).marginTop) || 0;
        cardGrowth = content.getBoundingClientRect().height + marginTop;
      }

      followers.forEach((el, i) => {
        const after = boxTop(el);
        const was = before[i];

        // Only just appeared - the Lyrics button, as a song starts - so it
        // has no old place of its own. It rides down with the card's bottom
        // edge, the way it would have if it had been there all along.
        if (was === null) {
          if (after !== null) {
            track(el.animate(
              [
                { opacity: 0, translate: "0 " + -cardGrowth + "px" },
                { opacity: 1, translate: "0 0" },
              ],
              { duration: SLIDE_MS, easing: SLIDE_EASE }
            ));
          }
          return;
        }

        if (after === null) return;

        const dy = was - after;
        if (Math.abs(dy) < 0.5) return;

        // `translate`, not `transform`, so anything that already has a
        // transform of its own keeps it.
        track(el.animate(
          [{ translate: "0 " + dy + "px" }, { translate: "0 0" }],
          { duration: SLIDE_MS, easing: SLIDE_EASE }
        ));
      });
    });
  }

  // Everything that comes after `el` in the page, so everything its height
  // pushes about: its later siblings, then its parent's, and so on up. Fixed
  // things, the header and the lyrics overlay, stay where they are anyway.
  function elementsBelow(el) {
    const found = [];
    let node = el;

    while (node && node !== document.body) {
      let next = node.nextElementSibling;
      while (next) {
        if (getComputedStyle(next).position !== "fixed") found.push(next);
        next = next.nextElementSibling;
      }
      node = node.parentElement;
    }

    return found;
  }

  // null for something not on the page at all (display:none).
  function boxTop(el) {
    if (!el.getClientRects().length) return null;
    return el.getBoundingClientRect().top;
  }

  function track(animation) {
    slideAnimations.push(animation);
  }

  // Jumps any slide still going to its end, so a new one measures from where
  // things really are rather than from halfway through the last.
  function settleSlide() {
    for (const animation of slideAnimations) animation.cancel();
    slideAnimations = [];

    const cleanup = slideCleanup;
    slideCleanup = null;
    if (cleanup) cleanup();
  }

  // How tall the card is when the visitor leaves, for settings.js to hold open
  // next time. Taken on the way out because by then the card has long since
  // finished opening, mid-animation heights would be wrong.
  function rememberCardHeight() {
    // Left before presence came in (or switched tabs that early), so this
    // visit knows nothing new; keep what the last one saved.
    if (!firstAnswerSeen) return;

    const open = cardOpen;

    // The whole section, so the Lyrics button under the card is counted too.
    const section = document.querySelector(".presenceWrapper");

    // Which music card it was, if any, so the placeholder can take the same
    // shape: "playing", "last" for the docked last-played card, or
    // "programs" for no music card at all.
    let kind = "programs";
    if (isVisible(els.amCard)) {
      kind = "playing";
      if (els.amCard.classList.contains("lastPlayed")) kind = "last";
    }

    // And the row of program cards: how many, and how tall the row was -
    // every card in it is the same height.
    let programs = 0;
    for (const card of otherCards.values()) {
      if (isVisible(card.el)) programs++;
    }

    let rowHeight = 0;
    for (const card of allCards()) {
      if (card.parentElement !== els.strip) continue;
      if (!isVisible(card)) continue;

      rowHeight = card.offsetHeight;
      break;
    }

    try {
      if (open && section) {
        localStorage.setItem("presenceReserve", String(section.offsetHeight));
        localStorage.setItem("presenceReserveKind", kind);
        localStorage.setItem("presenceReserveCards", String(programs));
        localStorage.setItem("presenceReserveRow", String(rowHeight));
      } else {
        localStorage.removeItem("presenceReserve");
        localStorage.removeItem("presenceReserveKind");
        localStorage.removeItem("presenceReserveCards");
        localStorage.removeItem("presenceReserveRow");
      }
    } catch {
      // Storage blocked, the next visit just grows the card instead.
    }
  }

  function updateActivityInfo(activities, status) {
    // With nothing playing, the music card shows the last song instead.
    const last = window.Presence.lastPlayed(presence);

    // Discord only reports activity while online, but the aridan-presence
    // agent reports it with Discord closed too, so either one opens this.
    // So does a last song to show.
    show(els.presenceCard, status === "online" || activities.length > 0 || !!last);

    // Nothing at all: the whole card collapses, and the collapse needs a height
    // to shrink from, so the last frame is left mounted rather than emptied out
    // first. #loadedPresence's delayed visibility takes it out of the a11y tree
    // once the transition has finished.
    if (!activities.length && !last) {
      setLastPlayedMode(false);
      return;
    }

    const appleMusic = window.Presence.appleMusic(presence);
    const others = activities.filter((a) => !window.Presence.isAppleMusic(a));

    animateActivityChange(() => {
      if (appleMusic) {
        updateAppleMusicInfo(appleMusic);
      } else if (last) {
        updateLastPlayedInfo(last);
      } else {
        setLastPlayedMode(false);
        show(els.amCard, false);
      }

      updateOtherCards(others);
      placeMusicCard(!appleMusic && !!last);
    });
  }

  // A song that's on leads the strip. The last one played is only a memory,
  // so it is docked under the strip instead, out of the row of things that
  // are actually running, in its own short, wide layout.
  function placeMusicCard(lastPlayed) {
    const card = els.amCard;
    const strip = els.strip;
    const scroller = els.scroller;
    if (!card || !strip || !scroller) return;

    if (lastPlayed) {
      if (scroller.nextElementSibling !== card) scroller.after(card);
    } else if (strip.firstElementChild !== card) {
      strip.prepend(card);
    }
  }

  // A card for every program, in the strip after the music card, or on their
  // own while it is docked - see placeMusicCard(). Cards are kept by key
  // from one update to the next, so the cover in each is not loaded again
  // and the FLIP in animateActivityChange() can tell a moved card from a new
  // one.
  function updateOtherCards(others) {
    const sorted = sortByOpened(others);
    const keys = cardKeys(sorted);

    const next = new Map();

    for (let i = 0; i < sorted.length; i++) {
      const key = keys[i];

      let card = otherCards.get(key);
      if (!card) {
        card = makeOtherCard();
      }
      if (!card) continue;

      next.set(key, card);
      fillOtherCard(card, sorted[i]);
    }

    // Programs that have closed.
    for (const [key, card] of otherCards) {
      if (next.has(key)) continue;
      card.el.remove();
    }

    // Appending a card that is already in the strip moves it, so this puts
    // them all in order, new ones included, after the music card.
    for (const card of next.values()) {
      els.strip.appendChild(card.el);
    }

    otherCards = next;
    forgetClosed(keys);
  }

  // Music first, the music card above being the first of all. Anything else
  // listening, Spotify through Discord say, leads the rest the same way.
  // Then in the order the programs were opened, oldest first. sort() keeps
  // ties in the order they came in, which for the agent is the order the
  // apps connected to it.
  function sortByOpened(activities) {
    const music = [];
    const programs = [];

    for (const a of activities) {
      if (a.type === LISTENING) {
        music.push(a);
      } else {
        programs.push(a);
      }
    }

    const keys = cardKeys(programs);
    const opened = new Map();
    for (let i = 0; i < programs.length; i++) {
      opened.set(programs[i], openedAt(programs[i], keys[i]));
    }

    programs.sort((a, b) => opened.get(a) - opened.get(b));

    return music.concat(programs);
  }

  // Discord says when it was handed an activity, in created_at. The agent
  // sends no such thing, so for its activities the time this page first saw
  // them stands in.
  function openedAt(activity, key) {
    if (typeof activity.created_at === "number") {
      return activity.created_at;
    }

    if (!firstSeen.has(key)) {
      firstSeen.set(key, Date.now());
    }

    return firstSeen.get(key);
  }

  // A program that closes and opens again counts as newly opened.
  function forgetClosed(keys) {
    for (const key of firstSeen.keys()) {
      if (!keys.includes(key)) firstSeen.delete(key);
    }
  }

  // What tells one program from another across updates: its application id,
  // or its name when it has none. Two of the same, which Discord can send,
  // are told apart by how many came before.
  function cardKeys(activities) {
    const counts = new Map();
    const keys = [];

    for (const a of activities) {
      const base = a.application_id || a.name || "";
      const count = counts.get(base) || 0;
      counts.set(base, count + 1);

      keys.push(base + "#" + count);
    }

    return keys;
  }

  function makeOtherCard() {
    const template = els.otherTemplate;
    if (!template || !els.strip) return null;

    const el = template.content.firstElementChild.cloneNode(true);
    el.classList.add("activity");

    // Same as the music card: show() puts it on screen once it is filled.
    el.style.display = "none";

    const parts = {
      // The three kinds of picture - see showPicture().
      gameCase: el.querySelector(".gameCase"),
      caseLogo: el.querySelector(".gameCaseLogo"),
      caseCover: el.querySelector(".gameCaseCover"),
      art: el.querySelector(".activityArt"),
      logo: el.querySelector(".activityLogoLarge"),
      smallLogo: el.querySelector(".activityLogoSmall"),
      tile: el.querySelector(".activityTile"),
      tileIcon: el.querySelector(".activityTileIcon"),
      tileImage: el.querySelector(".activityTileImage"),

      name: el.querySelector(".activityName"),
      details: el.querySelector(".activityDetails"),
      state: el.querySelector(".activityState"),
      clock: el.querySelector(".activityClock"),

      // "Playing for {0}" or "Running for {0}" - see isGame().
      verb: "Running for {0}",

      track: el.querySelector(".activityProgressTrack"),
      bar: el.querySelector(".activityProgressBar"),
      live: el.querySelector(".activityLiveTrack"),
      hidesUntimed: true,

      badge: el.querySelector(".storeBadge"),
      badgeImage: el.querySelector(".storeBadgeImage"),
    };

    // Every image the card loads, for when they all have to start over -
    // see onSettingsChange() and onMotionChange().
    parts.images = [parts.caseCover, parts.logo, parts.smallLogo, parts.tileImage];

    for (const img of parts.images) {
      if (!img) continue;

      img.addEventListener("load", () => {
        rememberShape(img);

        // A late cover can change how wide the strip is - see initStripNav().
        updateStripNav();
      });
    }

    const card = { el, parts, activity: null };
    translateCard(card);

    return card;
  }

  // An image is sized against the room it has (see .activityLogoLarge in
  // presence.css), which needs its shape: how wide it is for how tall. Only
  // known once it has loaded, and the 1px placeholder doesn't count.
  function rememberShape(img) {
    if (img.src.startsWith("data:")) return;
    if (!img.naturalWidth) return;
    if (!img.naturalHeight) return;

    const ratio = img.naturalWidth / img.naturalHeight;
    img.style.setProperty("--ratio", String(ratio));
  }

  // The template is outside i18n.js's reach (it is not in the page), so its
  // words are put in here, and again when the language changes.
  function translateCard(card) {
    const parts = card.parts;

    if (card.activity) {
      updateActivityTime(card.activity.timestamps, parts);
    }
  }

  function fillOtherCard(card, a) {
    const parts = card.parts;
    card.activity = a;

    show(card.el, true);

    const machine = CONSOLES.get(a.platform) || null;

    showPicture(parts, a, machine);

    setText(parts.name, a.name);
    setText(parts.details, shown(a.details));
    setText(parts.state, shown(a.state || ""));

    if (isGame(a)) {
      parts.verb = "Playing for {0}";
    } else {
      parts.verb = "Running for {0}";
    }

    updateActivityTime(a.timestamps, parts);
    updateProgressBar(a.timestamps, parts);

    updateStoreBadge(parts, a, machine);
  }

  // A console game gets its store's badge, when the store has one.
  function updateStoreBadge(parts, a, machine) {
    const badge = parts.badge;
    if (!badge) return;

    let official = null;
    if (machine) official = machine.badge;

    if (!official) {
      badge.classList.add("hide");
      badge.removeAttribute("href");
      return;
    }

    badge.href = official.url(a.name);
    badge.title = a.name;

    // Only set when it changes, so the image isn't asked for again on
    // every presence update.
    if (parts.badgeImage.getAttribute("src") !== official.image) {
      parts.badgeImage.src = official.image;
    }
    parts.badgeImage.alt = official.alt;

    badge.classList.remove("hide");
  }

  // One picture per card, whichever fits what Discord sent:
  //
  //   a console game with an image   its case, the image as the cover
  //   anything else with an image    the image itself, the small one on its
  //                                  corner if there is one
  //   only a small image             that, in a tile - kept at its own size
  //                                  rather than blown up blurry
  //   no image at all                the program's icon in a tile
  function showPicture(parts, a, machine) {
    const large = window.Presence.artwork(a, "large_image");
    const small = window.Presence.artwork(a, "small_image");

    let picture = "tile";
    if (large && machine) {
      picture = "case";
    } else if (large) {
      picture = "art";
    }

    parts.gameCase?.classList.toggle("hide", picture !== "case");
    parts.art?.classList.toggle("hide", picture !== "art");
    parts.tile?.classList.toggle("hide", picture !== "tile");

    if (picture === "case") {
      parts.gameCase.classList.toggle("playstation", machine.caseClass === "playstation");
      parts.gameCase.classList.toggle("xbox", machine.caseClass === "xbox");
      parts.caseLogo.className = ["gameCaseLogo"].concat(machine.logo).join(" ");

      updateImage(parts.caseCover, a, a.assets.large_text, "large_image");
      return;
    }

    if (picture === "art") {
      updateImage(parts.logo, a, a.assets.large_text, "large_image");

      if (small) {
        updateImage(parts.smallLogo, a, a.assets.small_text, "small_image");
      } else {
        parts.smallLogo.style.display = "none";
      }
      return;
    }

    if (small) {
      parts.tileIcon.classList.add("hide");
      updateImage(parts.tileImage, a, a.assets.small_text, "small_image");
      return;
    }

    parts.tileImage.style.display = "none";
    parts.tileIcon.classList.remove("hide");
    updateActivityIcon(parts.tileIcon, a);
  }

  // Discord calls everything "playing", a code editor included, so this
  // goes by other things. A console only runs games, and Discord only rates
  // games (content_classification holds the PEGI and ESRB ratings). Beyond
  // those, the games activityIcons.js knows by name. Anything else is
  // "running": that is true of a game too, while "playing" a code editor
  // isn't.
  function isGame(a) {
    if (CONSOLES.has(a.platform)) return true;
    if (a.content_classification) return true;

    if (window.ActivityIcons && window.ActivityIcons.isListedGame(a)) {
      return true;
    }

    return false;
  }

  // The program's own logo when Font Awesome has one, or one for its kind of
  // program - see activityIcons.js. The window otherwise.
  function updateActivityIcon(el, activity) {
    if (!el) return;
    if (!window.ActivityIcons) return;

    const classes = window.ActivityIcons.iconFor(activity);
    el.className = ["activityTileIcon"].concat(classes).join(" ");
  }

  // The cards sit in a centred flex row, so revealing one also shoves its
  // neighbour sideways. FLIP: note where each card is, apply the change, then
  // animate from the old box, new cards come into focus the same way the whole
  // card does on load (presence-focus-in in presence.css), existing ones slide
  // across.
  function animateActivityChange(mutate) {
    if (reduceMotion()) {
      mutate();
      return;
    }

    // First presence on load: the whole card is about to come into focus, so
    // the cards inside it doing it again on top would only blur twice.
    if (!firstAnswerSeen) {
      mutate();
      return;
    }

    const before = new Map();
    for (const card of allCards()) {
      if (isVisible(card)) before.set(card, card.getBoundingClientRect());
    }

    mutate();

    // Asked again: the change can have added cards or taken some away.
    for (const card of allCards()) {
      if (!isVisible(card)) continue;

      const previous = before.get(card);
      if (!previous) {
        const entering = card.animate(
          [
            { opacity: 0, filter: "blur(10px)", transform: "scale(.94)" },
            { opacity: 1, filter: "blur(0)", transform: "none" },
          ],
          { duration: CARD_MS, easing: CARD_EASE }
        );
        holdStripNav(entering);
        continue;
      }

      const now = card.getBoundingClientRect();
      const dx = previous.left - now.left;
      const dy = previous.top - now.top;

      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        const sliding = card.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
          { duration: CARD_MS, easing: CARD_EASE }
        );
        holdStripNav(sliding);
      }
    }
  }

  // Keeps the strip's arrows as they are until this animation is over, then
  // measures again - see updateStripNav(). Cancelled counts as over too, so a
  // change that interrupts another cannot leave the arrows stuck.
  function holdStripNav(animation) {
    cardsMoving++;

    let done = false;
    function settle() {
      if (done) return;
      done = true;

      cardsMoving--;
      if (cardsMoving === 0) {
        updateStripNav();
      }
    }

    animation.addEventListener("finish", settle);
    animation.addEventListener("cancel", settle);
  }

  // The music card, then every program's, in the order they are in.
  function allCards() {
    const cards = [];
    if (els.amCard) cards.push(els.amCard);

    for (const card of otherCards.values()) {
      cards.push(card.el);
    }

    return cards;
  }

  function updateAppleMusicInfo(a) {
    show(els.amCard, true);
    setLastPlayedMode(false);

    updateImage(els.amActivityLogoLarge, a, a.assets?.large_text);

    setText(els.amActivityName, a.name);
    setText(els.amActivityState, shown(artistOf(a.state)));
    setText(els.amActivityDetails, shown(a.details));
    markArtist(a);

    updateActivityTime(a.timestamps, amParts);
    updateProgressBar(a.timestamps, amParts);

    refreshLinkIfNewTrack(a);
  }

  // The same card with the last song in it, a still record, and when it
  // stopped where the progress bar was.
  function updateLastPlayedInfo(last) {
    const a = last.activity;

    show(els.amCard, true);
    setLastPlayedMode(true);
    lastPlayedAt = last.at;

    updateImage(els.amActivityLogoLarge, a, a.assets?.large_text);

    setText(els.amActivityName, translate("Last played"));
    setText(els.amActivityState, shown(artistOf(a.state)));
    setText(els.amActivityDetails, shown(a.details));
    markArtist(a);

    updateLastPlayedAgo();
    syncAgoTimer();

    // Still worth a link: it is a song someone might want to hear.
    refreshLinkIfNewTrack(a);
  }

  // A couple of artists get something when their name is hovered - see
  // initArtistEggs(). Any credited artist counts, so a feature does too.
  function markArtist(a) {
    if (!els.amCard) return;

    const artists = splitArtists(a.state).map((name) => name.toLowerCase());

    if (artists.includes("lorde")) {
      els.amCard.dataset.artist = "lorde";
      return;
    }

    if (artistBubble) artistBubble.hide();

    if (artists.includes("taylor swift")) {
      els.amCard.dataset.artist = "taylor";
    } else {
      delete els.amCard.dataset.artist;
    }
  }

  // While the pointer is on the artist's name: Randy as Lorde, from the clip,
  // for a Lorde song, and a 13 for a Taylor Swift one, her lucky number -
  // the way she drew it on her hand. The bubble floats on the page rather
  // than in the card, which the strip of activities would cut off.
  function initArtistEggs() {
    const name = els.amActivityState;
    if (!name) return;
    if (typeof speechBubble !== "function") return;

    // Under the name itself, not the middle of the line it's on - in the
    // last-played layout, the name sits on the left of a wide line.
    function nameBox() {
      const range = document.createRange();
      range.selectNodeContents(name);
      return range.getBoundingClientRect();
    }

    artistBubble = speechBubble(name, { floating: true, gifWidth: 150, box: nameBox });

    onHover(name, () => {
      const artist = els.amCard?.dataset.artist;

      // The 13 has a look of its own - see .luckyThirteen in presence.css.
      artistBubble.element.classList.toggle("luckyThirteen", artist === "taylor");

      if (artist === "lorde") {
        // No time limit: it loops for as long as the pointer stays on the name.
        artistBubble.showGif(LORDE_GIF, LORDE_LINE);
      } else if (artist === "taylor") {
        artistBubble.show(TAYLOR_LINE);
      }
    }, artistBubble.hide);
  }




  // The class swaps the progress bar for the "ago" line and stops the record
  // spinning - see presence.css.
  function setLastPlayedMode(yes) {
    if (els.amCard) {
      els.amCard.classList.toggle("lastPlayed", yes);
    }

    if (!yes) {
      lastPlayedAt = 0;
      syncAgoTimer();
    }
  }

  function updateLastPlayedAgo() {
    const el = els.amLastPlayedAgo;
    if (!el) return;
    if (!lastPlayedAt) return;

    el.textContent = timeAgo(lastPlayedAt);

    // The exact time, for anyone who hovers.
    el.title = new Date(lastPlayedAt).toLocaleString(currentLanguage());
  }

  function syncAgoTimer() {
    clearInterval(agoTimer);
    agoTimer = 0;

    if (!lastPlayedAt) return;
    agoTimer = setInterval(updateLastPlayedAgo, AGO_REFRESH_MS);
  }

  // "3 hours ago", in whichever language the site is in.
  function timeAgo(at) {
    const elapsed = Math.max(0, (Date.now() - at) / 1000);
    const format = relativeTimeFormat();

    // numeric: "auto" turns 0 seconds into "now" rather than "in 0 seconds".
    if (elapsed < 60) {
      return format.format(0, "second");
    }

    for (const step of AGO_UNITS) {
      if (elapsed >= step.seconds) {
        const count = Math.floor(elapsed / step.seconds);
        return format.format(-count, step.unit);
      }
    }

    return format.format(0, "second");
  }

  function relativeTimeFormat() {
    // numeric: "auto" says "yesterday" rather than "1 day ago".
    const options = { numeric: "auto" };

    try {
      return new Intl.RelativeTimeFormat(currentLanguage(), options);
    } catch {
      return new Intl.RelativeTimeFormat("en", options);
    }
  }

  function currentLanguage() {
    if (window.i18n && window.i18n.lang) return window.i18n.lang;
    return "en";
  }

  // `value`, when there is one, takes the place of "{0}".
  function translate(english, value) {
    if (window.i18n) return window.i18n.t(english, value);
    if (value === undefined) return english;
    return english.split("{0}").join(value);
  }

  // The Apple Music lookup costs a few network round trips, so it only runs
  // when the track itself has actually changed, not on every presence update.
  // The artwork is left out of the key: the agent can swap Cider's cover for
  // Apple's partway through a song, and that is still the same song.
  function refreshLinkIfNewTrack(a) {
    const parts = [a.details, a.state, a.assets?.large_text];
    const trackKey = parts.join("|");

    if (trackKey === lastTrackKey) return;

    lastTrackKey = trackKey;
    refreshAppleMusicLink(a.details, a.state, a.assets?.large_text, a.assets?.large_image);
  }

  // `parts` is amParts or one program card's. A program's bar is only there
  // when it has an end to count to; the music card's just stays empty.
  // A program with only a start gets the live bar instead, which has nothing
  // to fill and drifts back and forth (see .activityLiveBar in presence.css).
  function updateProgressBar(timestamps, parts) {
    const bar = parts.bar;
    const track = parts.track;
    if (!bar) return;

    const start = +new Date(timestamps?.start || 0);
    const end = +new Date(timestamps?.end || 0);
    // A zero-length window would divide by zero.
    const timed = start > 0 && end > start;

    if (parts.hidesUntimed) {
      track?.classList.toggle("hide", !timed);
    }

    if (parts.live) {
      const counting = start > 0 && !timed;
      parts.live.classList.toggle("hide", !counting);
    }

    let pct = 0;
    if (timed) {
      const through = (Date.now() - start) / (end - start);
      pct = clamp(through * 100, 0, 100);
    }

    // scaleX rather than width: a transform animates without redoing layout.
    bar.style.transform = "scaleX(" + (pct / 100) + ")";

    const rounded = String(Math.round(pct));
    if (track && track.getAttribute("aria-valuenow") !== rounded) {
      track.setAttribute("aria-valuenow", rounded);
    }
  }

  // A program's line under its name: "Playing for 1:36:34", or "13:27 left"
  // when it has an end. The music card has no such line (amParts.clock).
  function updateActivityTime(timestamps, parts) {
    if (!parts.clock) return;

    const now = Date.now();

    let seconds = null;

    if (timestamps?.end) {
      seconds = (new Date(timestamps.end).getTime() - now) / 1000;
    } else if (timestamps?.start) {
      seconds = (now - new Date(timestamps.start).getTime()) / 1000;
    }

    // No times at all: the line goes rather than showing "-:-".
    if (seconds === null) {
      setText(parts.clock, "");
      return;
    }

    let text = "";
    if (timestamps?.end) {
      text = translate("{0} left", clock(seconds));
    } else {
      text = translate(parts.verb, clock(seconds));
    }

    setText(parts.clock, text);
  }

  function clock(seconds) {
    const total = Math.max(0, Math.floor(seconds));

    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;

    const parts = [];
    if (hours > 0) parts.push(hours);
    parts.push(minutes);
    parts.push(secs);

    const padded = parts.map((n) => String(n).padStart(2, "0"));
    return padded.join(":");
  }

  // Best-looking version last: each rung is fetched behind the one on screen.
  // `which` is the asset: "large_image", or "small_image" on a program card.
  function artworkLadder(activity, which) {
    const art = window.Presence.artwork(activity, which);
    if (!art) return [];

    if (art.appAsset) {
      return [{
        url: art.appAsset(HIGH_RES),
        label: "activity icon (" + HIGH_RES + "px)",
      }];
    }

    // Covers from the aridan-presence agent come as plain Apple addresses with
    // no Discord proxy to go through, so their first rung is Apple's own.
    const ladder = [];

    if (art.proxy) {
      ladder.push({
        url: art.proxy(HIGH_RES),
        label: "standard definition album cover (" + HIGH_RES + "px)",
      });
    } else if (art.mzstatic) {
      ladder.push({
        url: art.mzstatic(APPLE_RES),
        label: "album cover (" + APPLE_RES + "px)",
      });
    }

    // With Reduce motion on, the animated rungs are never fetched at all, not
    // just paused - the still HD cover takes their place where there is one.
    const still = reduceMotion();

    // Cider's animated original from the agent, after the still is already
    // showing. There is no proxy to shrink it through, so it is the full file
    // - the cost of having it move at all with Discord closed.
    if (art.animated && !still) {
      ladder.push({
        url: art.animated,
        label: "animated album cover (original)",
      });
    } else if (art.mzstatic) {
      // No upgrade: the first rung is already sharp at this size.
    } else if (art.direct && art.proxy && still) {
      // Without "&animated=true" Discord's proxy hands back the first frame.
      ladder.push({
        url: art.proxy(UPGRADE_RES),
        label: "high definition album cover (" + UPGRADE_RES + "px)",
      });
    } else if (art.direct && art.proxy) {
      ladder.push({
        url: art.proxy(HIGH_RES, "&animated=true"),
        label: "animated standard definition album cover (" + HIGH_RES + "px)",
      });
      // Through the proxy at UPGRADE_RES, not straight from the original: on
      // the Cider host that can be a multi-megabyte file thousands of pixels
      // across, and the browser keeps every frame of it decoded in memory -
      // for a cover shown at 96px.
      ladder.push({
        url: art.proxy(UPGRADE_RES, "&animated=true"),
        label: "animated high definition album cover (" + UPGRADE_RES + "px)",
      });
    }

    return ladder;
  }

  const artState = new WeakMap();

  function updateImage(el, activity, alt, which = "large_image") {
    if (!el) return;

    const ladder = artworkLadder(activity, which);
    if (!ladder.length) {
      el.style.display = "none";
      return;
    }

    // Set on every update, not only when the art changes, so turning
    // "Hide explicit language" on or off reaches an album name already shown.
    const label = shown(alt || activity.assets?.[which] || "");
    el.alt = label;
    el.title = label;

    const state = artState.get(el) || { src: "", token: 0 };

    // Already showing one of the rungs for this same cover, so leave it be.
    // Without this, every presence update would restart the whole climb.
    const alreadyShowing = ladder.some((rung) => rung.url === state.src);
    if (alreadyShowing) return;

    // Bumping the token makes any climb still in flight abandon itself.
    state.token++;
    artState.set(el, state);

    // Shown again after being hidden: see restartSpin() in general.js.
    const wasHidden = el.style.display === "none";
    el.style.display = "block";
    if (wasHidden && window.restartSpin) window.restartSpin(el);

    climb(el, ladder, 0, state.token, false);
  }

  // Each rung is loaded out of sight and only swapped in once ready, so the
  // cover never blinks. `showing` is whether anything is on screen yet.
  function climb(el, ladder, index, token, showing) {
    const rung = ladder[index];
    if (!rung) return;
    if (showing && !upgradeArt) return;

    log("Loading " + rung.label);

    preload(rung.url).then(() => {
      const state = artState.get(el);

      if (!state) return;
      if (state.token !== token) return;

      el.src = rung.url;
      state.src = rung.url;

      // A new image on a turning cover: see restartSpin() in general.js.
      if (window.restartSpin) window.restartSpin(el);

      climb(el, ladder, index + 1, token, true);
    }).catch(() => {
      warn("Could not load " + rung.label);

      climb(el, ladder, index + 1, token, showing);
    });
  }

  function preload(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();

      img.onload = () => resolve(url);
      img.onerror = () => reject(new Error("Artwork failed: " + url));

      // Setting src last is deliberate: a cached image can fire onload the
      // instant this line runs, so the handlers have to already be attached.
      img.src = url;
    });
  }

  // A plain fetch: itunes.apple.com answers with Access-Control-Allow-Origin: *.
  // This used to be JSONP, a <script> injected for every lookup, which meant
  // the CSP had to let Apple's server run code on the page, and which Firefox
  // now and then blocked under default-src anyway.
  async function itunes(path, params) {
    const query = new URLSearchParams(params);
    const url = "https://itunes.apple.com/" + path + "?" + query;

    const response = await fetchItunes(url);
    return response?.results || [];
  }

  async function fetchItunes(url, timeoutMs = 6000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error("HTTP " + response.status);

      // Sent as text/javascript, but without a callback the body is JSON.
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // Intl.Locale rather than the last two characters of the tag: a bare "sv"
  // would read as "SV", which Apple accepts as El Salvador. maximize() fills in
  // the likely region when the tag has none: sv -> SE, da -> DK, bs -> BA.
  function browserStorefront() {
    let tags = navigator.languages;
    if (!tags || !tags.length) tags = [navigator.language];

    for (const tag of tags) {
      if (!tag) continue;

      try {
        const region = new Intl.Locale(tag).maximize().region;
        if (region) return region.toLowerCase();
      } catch {
        }
    }

    return "us";
  }

  const LANGUAGE_STOREFRONTS = { en: "us", sv: "se", hr: "hr", bs: "ba" };

  // Asked for with ?l= on the link. Apple has no Bosnian interface, and
  // Bosnia's storefront serves Croatian, so bs maps there deliberately.
  const APPLE_UI_LANGUAGES = { en: "en", sv: "sv", hr: "hr", bs: "hr" };

  // Plain "en": every storefront answers it with its own English variant.
  const DEFAULT_APPLE_UI_LANGUAGE = "en";

  // The non-English interfaces each storefront offers; English is universal.
  const STOREFRONT_LANGUAGES = { se: ["sv"], hr: ["hr"], ba: ["hr"], us: [] };

  // Asking a store for a language it lacks does not fail - Apple quietly serves
  // that store's default, so a Croatian reader would land in Swedish. Ask for
  // English instead.
  function appleUiLanguage(store) {
    const siteLang = window.i18n?.lang || preferredLanguage();
    const wanted = APPLE_UI_LANGUAGES[siteLang] || DEFAULT_APPLE_UI_LANGUAGE;

    if (wanted === DEFAULT_APPLE_UI_LANGUAGE) return DEFAULT_APPLE_UI_LANGUAGE;

    const offered = STOREFRONT_LANGUAGES[store] || [];
    if (offered.includes(wanted)) return wanted;

    return DEFAULT_APPLE_UI_LANGUAGE;
  }

  // The two-letter country code in an Apple Music path.
  const STOREFRONT_IN_PATH = /music\.apple\.com\/([a-z]{2})\//;

  // The iOS search URL carries no country at all, which falls through to English.
  function storefrontOf(url) {
    const found = url.match(STOREFRONT_IN_PATH);
    if (!found) return "";
    return found[1];
  }

  // Apple's catalogue is per country: a Croatian release is absent from the US store.
  const FALLBACK_STOREFRONTS = ["se", "us", "hr", "ba"];

  // Worth linking to, but not worth asking: iTunes' search endpoint returns
  // nothing at all for Croatia, and a UPC lookup there lists the album without
  // its tracks. preferredStore() moves a track here afterwards instead.
  const UNSEARCHABLE_STOREFRONTS = ["hr"];

  // Best guess first: the chosen language, the browser locale, then the rest.
  function storefrontCascade() {
    const stores = [];

    function add(code) {
      if (!code) return;
      const lower = code.toLowerCase();
      if (!stores.includes(lower)) stores.push(lower);
    }

    add(LANGUAGE_STOREFRONTS[localStorage.getItem("lang")]);
    add(browserStorefront());
    for (const code of FALLBACK_STOREFRONTS) add(code);

    return stores;
  }

  function normalizeTitle(s) {
    return String(s)
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Lanyard sends every credited artist in one string. iTunes may list a
  // different subset, so a result counts as a match when it names all of them.
  function splitArtists(value) {
    return String(value || "")
      .trim()
      .replace(/^by\s+/i, "")
      .split(/,|&|feat\.?|featuring|with/i)
      .map((a) => a.trim())
      .filter(Boolean);
  }

  // Anchored: an artist can have "by" inside their name - "Bobby Womack" - and
  // only a leading one is Cider's prefix. Mirrored by artistOf() in lyrics.js.
  function artistOf(state) {
    return String(state || "").trim().replace(/^by\s+/i, "");
  }

  function pickTrack(results, titleN, artistsN) {
    return results.find((r) => {
      if (r.wrapperType && r.wrapperType !== "track") return false;
      if (normalizeTitle(r.trackName) !== titleN) return false;

      const artist = normalizeTitle(r.artistName);
      return artistsN.every((one) => artist.includes(one));
    });
  }

  // What each song's lookup found, kept as the promise so a second call while
  // the first is still out waits for it instead of asking again. "" means
  // nothing was found. A song that comes back later, or a language switch,
  // then costs no requests at all - preferredStore() re-homes what was found.
  const appleLinks = new Map();

  // Bumped by every call, so a slow lookup for the last song cannot put its
  // link on the badge after the next song has started.
  let appleLinkToken = 0;

  async function refreshAppleMusicLink(title, artist, album, artworkURL) {
    const badge = els.appleLink;
    if (!badge || !title || !artist) return;

    lastAppleTrack = { title, artist, album, artworkURL };

    appleLinkToken++;
    const token = appleLinkToken;

    const key = [title, artist, album].join("|");

    let found = appleLinks.get(key);
    if (found === undefined) {
      found = findAppleMusicLink(title, artist, album, artworkURL);
      appleLinks.set(key, found);

      // A failed lookup is forgotten, so the song gets another go next time
      // it comes on rather than a search link for good.
      found.then((href) => {
        if (href === null) appleLinks.delete(key);
      });
    }

    const href = await found;
    if (token !== appleLinkToken) return;

    const stores = storefrontCascade();

    if (href) {
      lastAppleHref = preferredStore(href, stores);
    } else {
      lastAppleHref = searchPageUrl(title, artist, album, stores[0]);
    }

    applyAppleHref();
  }

  // Tries the UPC from the artwork, then an exact title search, against each
  // storefront in turn. Whatever comes back already carries the right country
  // in its path, so it is used as given. "" when nothing matched, null when
  // the lookup itself failed.
  async function findAppleMusicLink(title, artist, album, artworkURL) {
    const stores = storefrontCascade();
    const searchable = stores.filter((s) => !UNSEARCHABLE_STOREFRONTS.includes(s));

    const titleN = normalizeTitle(title);
    const artistsN = splitArtists(artist).map(normalizeTitle);

    let href = "";

    try {
      for (const store of searchable) {
        const country = store.toUpperCase();

        href = await lookupById(artworkURL, country, titleN, artistsN);
        if (href) break;

        href = await lookupBySong(title, country, titleN, artistsN);
        if (href) break;
      }

      // The expensive route, once, in the first store that can answer.
      if (!href && searchable.length) {
        href = await lookupByAlbum(album, searchable[0].toUpperCase(), titleN, artistsN);
      }
    } catch (e) {
      warn("Apple Music lookup failed", e);
      return null;
    }

    return href;
  }

  // Kept apart from the lookup so a language switch only rewrites the query
  // string. lastAppleHref therefore holds the link WITHOUT the ?l= on it.
  function applyAppleHref() {
    const badge = els.appleLink;
    if (!badge || !lastAppleHref) return;

    const language = appleUiLanguage(storefrontOf(lastAppleHref));

    let separator = "?";
    if (lastAppleHref.includes("?")) separator = "&";

    badge.href = lastAppleHref + separator + "l=" + language;
  }

  // Apple's ids are global and the slug in the path is decorative, so re-homing
  // a link is only a matter of swapping the two-letter country code. This is
  // also the only way a track ever reaches the Croatian store.
  function preferredStore(foundUrl, stores) {
    const home = stores[0];
    if (!home) return foundUrl;

    return foundUrl.replace(STOREFRONT_IN_PATH, "music.apple.com/" + home + "/");
  }

  function searchPageUrl(title, artist, album, store) {
    const words = [title, artist, album].filter(Boolean).join(" ");
    const term = words.replace(/[+\s]+/g, " ").trim();

    // iOS resolves the storefront from the signed-in account, and a path with
    // one in it sends the app to the wrong country's catalogue.
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

    let base = "https://music.apple.com/" + store + "/search";
    if (isIOS) base = "https://music.apple.com/search";

    return base + "?term=" + encodeURIComponent(term);
  }

  /* Two shapes of artwork URL, needing different lookup parameters - passing a
   * UPC as id= returns nothing:
   *
   *   .../<uuid>/00843930036974.rgb.jpg/1024x1024bb.jpg   -> upc=
   *   .../v4/1444032175/600x600bb.jpg                      -> id=
   *
   * Cider's own host and covers named cover.jpg carry neither, so those skip
   * the lookup and fall through to the search route.
   */
  const UPC_IN_ARTWORK_URL = /\/(\d{8,})(?:\.[a-z]+)?\.jpg/i;
  const ID_IN_ARTWORK_URL = /\/v\d+\/(\d{8,})\//;

  function releaseLookup(artworkURL) {
    if (!artworkURL) return null;

    const upc = artworkURL.match(UPC_IN_ARTWORK_URL);
    if (upc) return { upc: upc[1] };

    const id = artworkURL.match(ID_IN_ARTWORK_URL);
    if (id) return { id: id[1] };

    return null;
  }

  async function lookupById(artworkURL, country, titleN, artistsN) {
    const params = releaseLookup(artworkURL);
    if (!params) return "";

    params.country = country;
    params.entity = "song";

    const results = await itunes("lookup", params);

    // Only an exact title match counts: an album lookup returns every track on
    // it, and a confidently wrong badge is worse than dropping to a search.
    const match = pickTrack(results, titleN, artistsN);
    if (match) return match.trackViewUrl;

    return "";
  }

  async function lookupBySong(title, country, titleN, artistsN) {
    const songs = await itunes("search", {
      term: title,
      entity: "song",
      attribute: "songTerm",
      limit: 25,
      country: country,
    });

    const match = pickTrack(songs, titleN, artistsN);
    if (match) return match.trackViewUrl;

    return "";
  }

  // Up to six requests, so this runs once rather than once per storefront.
  async function lookupByAlbum(album, country, titleN, artistsN) {
    if (!album) return "";

    const albums = await itunes("search", {
      term: album,
      entity: "album",
      attribute: "albumTerm",
      limit: 5,
      country: country,
    });

    for (const found of albums) {
      const artist = normalizeTitle(found.artistName);

      const sameArtist = artistsN.every((one) => artist.includes(one));
      if (!sameArtist) continue;

      const tracks = await itunes("lookup", {
        id: found.collectionId,
        entity: "song",
        country: country,
      });

      const track = pickTrack(tracks, titleN, artistsN);
      if (track) return track.trackViewUrl;
    }

    return "";
  }

  /* The clock and the progress bar are updated once a second, just after
     the moment the clock ticks over, so the two move together. More often
     changes nothing anyone can see - on a three-and-a-half minute song the
     bar moves about 1.4px a second - and every update is a new frame the
     browser has to draw. */

  // How long after the clock's turn the update lands, so the rounding in
  // clock() has definitely flipped by then.
  const TICK_LATE_MS = 20;

  function tick() {
    tickTimer = 0;
    updateTimes();
    tickTimer = setTimeout(tick, msUntilClockTurns());
  }

  // Lined up with whichever clock the card shows: counting down to the end
  // if the song has one, otherwise counting up from the start.
  function msUntilClockTurns() {
    const activities = presence?.activities || [];

    let timed = window.Presence.appleMusic(presence);
    if (!timed?.timestamps) {
      timed = activities.find((a) => a?.timestamps);
    }

    const stamps = timed?.timestamps;
    const now = Date.now();

    let wait = 1000 - (now % 1000);

    if (stamps?.end) {
      const remaining = new Date(stamps.end).getTime() - now;
      wait = remaining % 1000;
    } else if (stamps?.start) {
      const elapsed = now - new Date(stamps.start).getTime();
      wait = 1000 - (elapsed % 1000);
    }

    // Past the end, the remainder comes out negative.
    if (wait <= 0) {
      wait = wait + 1000;
    }

    return wait + TICK_LATE_MS;
  }

  function updateTimes() {
    // Nothing to update while the lyrics overlay covers the page, or the tab
    // is in the background. Both catch up the moment they end - see the
    // listeners below.
    if (document.documentElement.classList.contains("lyricsOpen")) return;
    if (document.hidden) return;

    const music = window.Presence.appleMusic(presence);

    if (music) {
      updateProgressBar(music.timestamps, amParts);
      updateActivityTime(music.timestamps, amParts);
    }

    for (const card of otherCards.values()) {
      const timestamps = card.activity?.timestamps;
      if (!timestamps) continue;

      updateActivityTime(timestamps, card.parts);
      updateProgressBar(timestamps, card.parts);
    }
  }

  // Straight back up to date when the page is on show again, rather than up
  // to a second later with the time from before.
  window.addEventListener("lyrics:close", function () {
    if (tickTimer) updateTimes();
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) rememberCardHeight();
    if (tickTimer) updateTimes();
  });

  window.addEventListener("pagehide", rememberCardHeight);

  // No point keeping a timer going when nothing on screen is counting.
  function syncTicker() {
    const activities = presence?.activities || [];
    const anythingTimed = activities.some((a) => {
      return a?.timestamps?.start || a?.timestamps?.end;
    });

    const wanted = window.Presence.autoUpdate && anythingTimed;

    // Started over on every presence update, not only the first: a new song
    // is shown at once, and its clock turns over at different moments from
    // the last one's, so the timer lines up with it afresh.
    if (wanted) {
      clearTimeout(tickTimer);
      tick();
      return;
    }

    if (!wanted && tickTimer) {
      clearTimeout(tickTimer);
      tickTimer = 0;
    }
  }

  // Applying an update is synchronous, so switching the spinner off in the same
  // task left it without a single frame to paint in, it could never be seen.
  // Hold it on long enough to register; back-to-back updates coalesce into one.
  function flashLoading() {
    clearTimeout(loaderTimer);
    setLoading(true);

    loaderTimer = setTimeout(() => {
      loaderTimer = null;
      setLoading(false);
    }, LOADER_MS);
  }

  function setLoading(isLoading) {
    for (const card of document.querySelectorAll(".activity")) {
      card.classList.toggle("loadingUpdating", isLoading);
    }
  }

  function handleError(e) {
    console.error("[presence.js]", e);
    // Only the copy is replaced, writing to #errorMessage itself would blow
    // away the icon paragraph along with it.
    if (els.errorText) els.errorText.textContent = `An error occurred: ${e?.message || e}`;
    showActivityCard(false);
    show(els.error, true);
  }

  // Recently played shows only its icon, in the music card's corner, so its
  // name goes in the tooltip. From the translation rather than the button,
  // which i18n.js may not have reached yet. Lyrics has its own, naming the
  // song, from lyrics.js.
  function labelCardCorners() {
    if (!els.recentBtn) return;
    els.recentBtn.title = translate("Recently played");
  }

  function initAccessibility() {
    els.amActivityLogoLarge?.setAttribute("alt", "Album art");
  }

  function show(el, yes) {
    if (!el) return;
    if (yes) el.style.display = "flex";
    else el.style.display = "none";
  }

  // What a song, artist or album is called on screen - see profanity.js. The
  // real names are still what the Apple Music lookup is given.
  function shown(text) {
    if (window.Profanity) return window.Profanity.clean(text);
    return text;
  }

  function setText(el, text) {
    if (!el) return;
    el.textContent = text ?? "";
    show(el, !!text);
  }

  function isVisible(el) {
    if (!el) return false;
    return getComputedStyle(el).display !== "none";
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function reduceMotion() {
    return document.documentElement.classList.contains("reduce-motion");
  }
})();
