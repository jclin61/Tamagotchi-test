(() => {
  'use strict';

  const SAVE_KEY = 'tamagotchi-gen1-save';

  // ----- Tunable timings (all in real minutes) -----
  const HATCH_MIN = 1.5;                 // egg hatches ~1.5 real minutes after creation
  const STAGE_AGE_MIN = {                // age (real minutes since hatch) at which stage begins
    baby: 0,
    child: 10,
    teen: 30,
    adult: 60,
  };
  const HUNGER_DECAY_MIN_PER_POINT = 6;   // lose 1 hunger point every N minutes
  const HAPPY_DECAY_MIN_PER_POINT = 7;
  const POOP_INTERVAL_MIN = 8;            // a new poop appears every N minutes
  const MAX_POOP = 4;
  const MAX_STAT = 4;
  const SICK_CHANCE_PER_MIN_WHEN_DIRTY = 0.02;
  const SICK_CHANCE_PER_MIN_WHEN_HUNGRY = 0.015;
  const POOP_NEGLECT_MIN = 20;             // minutes fully dirty before it counts as a care mistake
  const CARE_MISTAKE_LIMIT = 16;
  const UNTREATED_SICK_DEATH_MIN = 45;    // die if sick & untreated this long
  const MAX_CATCHUP_MIN = 60 * 24 * 30;   // cap catch-up simulation to 30 game-days worth of minutes

  const SPRITES = {
    egg: '🥚',
    baby: '🐣',
    child: '🐥',
    teen: '🐤',
    adult: '🐔',
    sick: '🤒',
    dead: '👼',
  };

  function freshState() {
    const now = Date.now();
    return {
      born: now,
      hatched: false,
      hatchAt: now + HATCH_MIN * 60000,
      stage: 'egg',
      hunger: MAX_STAT,
      happiness: MAX_STAT,
      discipline: 0,
      weight: 10,
      poopCount: 0,
      sick: false,
      sickSince: null,
      careMistakes: 0,
      hungerMistakeFlagged: false,
      happyMistakeFlagged: false,
      poopMistakeFlagged: false,
      poopDirtySince: null,
      sleeping: false,
      alive: true,
      deathReason: null,
      ageMinutes: 0,
      lastUpdate: now,
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return freshState();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return freshState();
      return parsed;
    } catch (e) {
      return freshState();
    }
  }

  function saveState(state) {
    localStorage.setItem(SAVE_KEY, JSON.stringify(state));
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  function isNight() {
    const h = new Date().getHours();
    return h >= 21 || h < 7;
  }

  class Tamagotchi {
    constructor() {
      this.state = loadState();
      this.el = {
        led: document.getElementById('led'),
        sprite: document.getElementById('sprite'),
        stage: document.getElementById('stage'),
        poopRow: document.getElementById('poopRow'),
        hungerPips: document.getElementById('hungerPips'),
        happyPips: document.getElementById('happyPips'),
        clock: document.getElementById('clock'),
        message: document.getElementById('message'),
        iconMenu: document.getElementById('iconMenu'),
        submenu: document.getElementById('submenu'),
        btnA: document.getElementById('btnA'),
        btnB: document.getElementById('btnB'),
        btnC: document.getElementById('btnC'),
        resetBtn: document.getElementById('resetBtn'),
      };
      this.icons = Array.from(this.el.iconMenu.querySelectorAll('.icon'));
      this.selectedIndex = 0;
      this.messageTimer = null;

      this.catchUp();
      this.bindEvents();
      this.render();

      setInterval(() => this.tickLive(), 5000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.catchUp();
      });
      window.addEventListener('focus', () => this.catchUp());
      window.addEventListener('beforeunload', () => saveState(this.state));
      setInterval(() => saveState(this.state), 15000);
    }

    // ---------- persistence / time travel ----------

    catchUp() {
      const now = Date.now();
      const s = this.state;
      if (!s.alive) {
        s.lastUpdate = now;
        this.render();
        return;
      }
      if (!s.hatched) {
        if (now >= s.hatchAt) {
          this.hatch();
        }
        s.lastUpdate = now;
        this.render();
        saveState(s);
        return;
      }

      let elapsedMs = now - s.lastUpdate;
      if (elapsedMs <= 0) {
        s.lastUpdate = now;
        return;
      }
      let elapsedMin = elapsedMs / 60000;
      elapsedMin = Math.min(elapsedMin, MAX_CATCHUP_MIN);

      // Simulate minute-by-minute so poop/sickness/care-mistakes/death are tracked accurately.
      const wholeMinutes = Math.floor(elapsedMin);
      for (let i = 0; i < wholeMinutes && s.alive; i++) {
        this.simulateMinute();
      }

      s.lastUpdate = now;

      this.updateStage();
      saveState(s);
      this.render();
    }

    tickLive() {
      // Runs while the page is open; also drives animations/clock even
      // when nothing has changed minute-wise yet.
      this.catchUp();
    }

    simulateMinute() {
      const s = this.state;
      if (!s.alive) return;

      s.ageMinutes += 1;

      if (!s.sleeping) {
        s.hunger = clamp(s.hunger - 1 / HUNGER_DECAY_MIN_PER_POINT, 0, MAX_STAT);
        s.happiness = clamp(s.happiness - 1 / HAPPY_DECAY_MIN_PER_POINT, 0, MAX_STAT);

        if (s.ageMinutes % POOP_INTERVAL_MIN === 0) {
          s.poopCount = clamp(s.poopCount + 1, 0, MAX_POOP);
        }

        if (s.poopCount >= MAX_POOP && Math.random() < SICK_CHANCE_PER_MIN_WHEN_DIRTY) {
          this.makeSick();
        }
        if (s.hunger <= 0 && Math.random() < SICK_CHANCE_PER_MIN_WHEN_HUNGRY) {
          this.makeSick();
        }
      }

      // Care mistakes are counted once per neglect *event* (crossing into empty,
      // or leaving a mess too long), not once per minute stuck there.
      if (s.hunger <= 0) {
        if (!s.hungerMistakeFlagged) {
          s.careMistakes += 1;
          s.hungerMistakeFlagged = true;
        }
      } else {
        s.hungerMistakeFlagged = false;
      }

      if (s.happiness <= 0) {
        if (!s.happyMistakeFlagged) {
          s.careMistakes += 1;
          s.happyMistakeFlagged = true;
        }
      } else {
        s.happyMistakeFlagged = false;
      }

      if (s.poopCount >= MAX_POOP) {
        if (s.poopDirtySince === null) s.poopDirtySince = s.ageMinutes;
        if (!s.poopMistakeFlagged && s.ageMinutes - s.poopDirtySince >= POOP_NEGLECT_MIN) {
          s.careMistakes += 1;
          s.poopMistakeFlagged = true;
        }
      } else {
        s.poopDirtySince = null;
        s.poopMistakeFlagged = false;
      }

      if (s.sick && s.sickSince) {
        const sickMinutes = (s.ageMinutes) - s.sickSince;
        if (sickMinutes >= UNTREATED_SICK_DEATH_MIN) {
          this.die('an untreated illness');
          return;
        }
      }

      if (s.careMistakes >= CARE_MISTAKE_LIMIT) {
        this.die('years of neglect');
        return;
      }

      this.updateStage();
    }

    makeSick() {
      const s = this.state;
      if (s.sick) return;
      s.sick = true;
      s.sickSince = s.ageMinutes;
    }

    die(reason) {
      const s = this.state;
      s.alive = false;
      s.deathReason = reason;
      s.stage = 'dead';
    }

    hatch() {
      const s = this.state;
      s.hatched = true;
      s.stage = 'baby';
      s.ageMinutes = 0;
      this.flashMessage('It hatched! Say hello.');
    }

    updateStage() {
      const s = this.state;
      if (!s.alive || !s.hatched) return;
      const m = s.ageMinutes;
      if (m >= STAGE_AGE_MIN.adult) s.stage = 'adult';
      else if (m >= STAGE_AGE_MIN.teen) s.stage = 'teen';
      else if (m >= STAGE_AGE_MIN.child) s.stage = 'child';
      else s.stage = 'baby';
    }

    // ---------- actions ----------

    feed(kind) {
      const s = this.state;
      if (!this.requireAlive()) return;
      if (kind === 'meal') {
        s.hunger = clamp(s.hunger + 1, 0, MAX_STAT);
        s.weight += 1;
        this.flashMessage('Yum! Hunger up.');
      } else {
        s.happiness = clamp(s.happiness + 1, 0, MAX_STAT);
        s.weight += 2;
        this.flashMessage('Snack time! A bit heavier now.');
      }
      this.closeSubmenu();
      saveState(s);
      this.render();
    }

    play() {
      const s = this.state;
      if (!this.requireAlive()) return;
      if (s.sleeping) {
        this.flashMessage("It's asleep, turn the lamp on first.");
        return;
      }
      s.happiness = clamp(s.happiness + 1, 0, MAX_STAT);
      s.weight = Math.max(8, s.weight - 1);
      this.flashMessage('Played together! Happiness up.');
      this.closeSubmenu();
      saveState(s);
      this.render();
    }

    clean() {
      const s = this.state;
      if (!this.requireAlive()) return;
      if (s.poopCount === 0) {
        this.flashMessage('Already spotless.');
        return;
      }
      s.poopCount = 0;
      this.flashMessage('All cleaned up!');
      this.closeSubmenu();
      saveState(s);
      this.render();
    }

    giveMedicine() {
      const s = this.state;
      if (!this.requireAlive()) return;
      if (!s.sick) {
        this.flashMessage("It's not sick right now.");
        return;
      }
      s.sick = false;
      s.sickSince = null;
      s.happiness = clamp(s.happiness - 1, 0, MAX_STAT);
      this.flashMessage('Medicine given, feeling better.');
      this.closeSubmenu();
      saveState(s);
      this.render();
    }

    discipline() {
      const s = this.state;
      if (!this.requireAlive()) return;
      s.discipline = clamp(s.discipline + 1, 0, MAX_STAT);
      s.happiness = clamp(s.happiness - 1, 0, MAX_STAT);
      this.flashMessage('A firm scolding.');
      this.closeSubmenu();
      saveState(s);
      this.render();
    }

    toggleLamp() {
      const s = this.state;
      if (!this.requireAlive()) return;
      s.sleeping = !s.sleeping;
      this.flashMessage(s.sleeping ? 'Lights out, sweet dreams.' : 'Rise and shine!');
      saveState(s);
      this.render();
    }

    showStatus() {
      const s = this.state;
      const ageDays = (s.ageMinutes / (60 * 24)).toFixed(2);
      this.flashMessage(
        `Stage: ${s.stage} | Weight: ${s.weight} | Discipline: ${s.discipline}/${MAX_STAT} | Mistakes: ${s.careMistakes} | Age: ${ageDays}g-days`,
        6000
      );
    }

    requireAlive() {
      if (!this.state.alive) {
        this.flashMessage('It has passed on. Press reset to start over.');
        return false;
      }
      if (!this.state.hatched) {
        this.flashMessage('Still an egg... be patient.');
        return false;
      }
      return true;
    }

    reset() {
      const ok = window.confirm('Reset your Tamagotchi? This cannot be undone.');
      if (!ok) return;
      this.state = freshState();
      saveState(this.state);
      this.closeSubmenu();
      this.flashMessage('A new egg has arrived...');
      this.render();
    }

    // ---------- UI wiring ----------

    bindEvents() {
      this.icons.forEach((icon, idx) => {
        icon.addEventListener('click', () => {
          this.selectedIndex = idx;
          this.openSubmenuFor(icon.dataset.action);
          this.render();
        });
      });

      this.el.btnA.addEventListener('click', () => this.moveSelection(-1));
      this.el.btnC.addEventListener('click', () => this.moveSelection(1));
      this.el.btnB.addEventListener('click', () => {
        const icon = this.icons[this.selectedIndex];
        this.openSubmenuFor(icon.dataset.action);
      });
      this.el.resetBtn.addEventListener('click', () => this.reset());
    }

    moveSelection(dir) {
      this.selectedIndex = (this.selectedIndex + dir + this.icons.length) % this.icons.length;
      this.closeSubmenu();
      this.render();
    }

    openSubmenuFor(action) {
      if (!this.requireAlive()) return;
      const sub = this.el.submenu;
      sub.innerHTML = '';
      sub.classList.remove('hidden');

      const addBtn = (label, handler) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.addEventListener('click', handler);
        sub.appendChild(b);
      };

      switch (action) {
        case 'feed':
          addBtn('🍚 Meal', () => this.feed('meal'));
          addBtn('🍬 Snack', () => this.feed('snack'));
          break;
        case 'play':
          addBtn('▶ Play', () => this.play());
          break;
        case 'medicine':
          addBtn('💊 Give medicine', () => this.giveMedicine());
          break;
        case 'clean':
          addBtn('🧹 Clean up', () => this.clean());
          break;
        case 'discipline':
          addBtn('✋ Scold', () => this.discipline());
          break;
        case 'lamp':
          this.toggleLamp();
          this.closeSubmenu();
          return;
        case 'status':
          this.showStatus();
          this.closeSubmenu();
          return;
      }
    }

    closeSubmenu() {
      this.el.submenu.classList.add('hidden');
      this.el.submenu.innerHTML = '';
    }

    flashMessage(text, duration = 3500) {
      this.el.message.textContent = text;
      this.el.message.dataset.flashing = '1';
      if (this.messageTimer) clearTimeout(this.messageTimer);
      this.messageTimer = setTimeout(() => {
        delete this.el.message.dataset.flashing;
        this.el.message.textContent = this.defaultMessage();
      }, duration);
    }

    defaultMessage() {
      const s = this.state;
      if (!s.alive) return `It passed away from ${s.deathReason}.`;
      if (!s.hatched) return 'A new egg has arrived...';
      if (s.sick) return 'It seems unwell — try medicine.';
      if (s.poopCount >= MAX_POOP) return 'It really needs cleaning!';
      if (s.hunger <= 1) return "It's hungry.";
      if (s.happiness <= 1) return "It's bored.";
      return 'All is well.';
    }

    // ---------- rendering ----------

    pips(container, value) {
      container.querySelectorAll('.pip').forEach(p => p.remove());
      for (let i = 0; i < MAX_STAT; i++) {
        const p = document.createElement('span');
        p.className = 'pip' + (i < Math.round(value) ? '' : ' empty');
        container.appendChild(p);
      }
    }

    render() {
      const s = this.state;

      this.pips(this.el.hungerPips, s.hunger);
      this.pips(this.el.happyPips, s.happiness);

      const now = new Date();
      this.el.clock.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      let spriteChar = SPRITES[s.stage] || SPRITES.egg;
      if (s.alive && s.hatched && s.sick) spriteChar = SPRITES.sick;
      if (!s.alive) spriteChar = SPRITES.dead;
      this.el.sprite.textContent = spriteChar;
      this.el.sprite.classList.toggle('sleeping', !!s.sleeping && s.alive);
      this.el.sprite.classList.toggle('sick', !!s.sick && s.alive);

      this.el.poopRow.innerHTML = '';
      if (s.alive) {
        for (let i = 0; i < s.poopCount; i++) {
          const span = document.createElement('span');
          span.textContent = '💩';
          this.el.poopRow.appendChild(span);
        }
      }

      this.el.led.className = 'led';
      if (!s.alive) this.el.led.classList.add('dead');
      else if (s.sick) this.el.led.classList.add('sick');

      this.icons.forEach((icon, idx) => {
        icon.classList.toggle('selected', idx === this.selectedIndex);
      });

      if (!this.el.message.dataset.flashing) {
        this.el.message.textContent = this.defaultMessage();
      }

      const stageDark = isNight() || s.sleeping;
      this.el.stage.style.filter = stageDark ? 'brightness(0.55)' : 'none';
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    window.tamagotchi = new Tamagotchi();
  });
})();
