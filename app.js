// ===== Lingua App - Frontend Logic =====
var S = {
  page: "search",
  month: new Date(),
  results: [],
  favs: [],
  groups: [],
  studyQueue: [],
  studyIndex: 0,
  studyStats: { total: 0, passed: 0 },
  studyRated: false,
  currentWordId: null,
  currentFavGroupId: null
};

function $(s) { return document.querySelector(s); }
function $$(s) { return document.querySelectorAll(s); }

function toast(msg) {
  var t = $("#toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(t._timer);
  t._timer = setTimeout(function(){ t.classList.add("hidden"); }, 2500);
}

function esc(s) {
  if (!s) return "";
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}


// ===== API =====

// --- IndexedDB Setup ---

var DB = null;

var DB_NAME = "lingua_standalone";

var DB_VERSION = 1;



function openDB() {

  return new Promise(function(resolve, reject) {

    var req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = function(e) {

      var db = e.target.result;

      if (!db.objectStoreNames.contains("words")) {

        var ws = db.createObjectStore("words", { keyPath: "id", autoIncrement: true });

        ws.createIndex("lang", "language", { unique: false });

        ws.createIndex("word", "word", { unique: false });

      }

      if (!db.objectStoreNames.contains("favorites")) {

        var fs = db.createObjectStore("favorites", { keyPath: "id", autoIncrement: true });

        fs.createIndex("word_id", "word_id", { unique: true });

      }

      if (!db.objectStoreNames.contains("groups")) {

        var gs = db.createObjectStore("groups", { keyPath: "id", autoIncrement: true });

      }

      if (!db.objectStoreNames.contains("checkins")) {

        var cs = db.createObjectStore("checkins", { keyPath: "id", autoIncrement: true });

        cs.createIndex("date", "checkin_date", { unique: true });

      }

      if (!db.objectStoreNames.contains("reviews")) {

        var rs = db.createObjectStore("reviews", { keyPath: "id", autoIncrement: true });

        rs.createIndex("word_id", "word_id", { unique: true });

      }

      if (!db.objectStoreNames.contains("settings")) {

        db.createObjectStore("settings", { keyPath: "key" });

      }

    };

    req.onsuccess = function(e) { DB = e.target.result; resolve(DB); };

    req.onerror = function(e) { reject(e); };

  });

}



function tx(store, mode) {

  return DB.transaction(store, mode || "readonly").objectStore(store);

}



function promisify(req) {

  return new Promise(function(resolve, reject) {

    req.onsuccess = function(e) { resolve(e.target.result); };

    req.onerror = function(e) { reject(e); };

  });

}



// --- Data Import ---

async function importWords(words) {

  var store = tx("words", "readwrite");

  var count = store.count();

  var existing = await promisify(count);

  if (existing > 0) return existing;

  

  var batch = [];

  for (var i = 0; i < words.length; i++) {

    var w = words[i];

    batch.push({ word: w.w, language: w.l, root: w.r, part_of_speech: w.p, definition: w.d });

    if (batch.length >= 500 || i === words.length - 1) {

      await new Promise(function(resolve, reject) {

        var t = DB.transaction("words", "readwrite");

        var s = t.objectStore("words");

        for (var j = 0; j < batch.length; j++) s.add(batch[j]);

        t.oncomplete = resolve;

        t.onerror = reject;

      });

      batch = [];

    }

  }

  return words.length;

}



// --- Word Search ---

async function searchWords(q, lang) {

  var hasArabic = /[\u0600-\u06FF]/.test(q);

  lang = lang === "auto" ? (hasArabic ? "ar" : "nl") : lang;

  var results = [];

  var store = tx("words");

  var cursor = store.openCursor();

  var qLower = q.toLowerCase();

  var count = 0;

  return new Promise(function(resolve) {

    cursor.onsuccess = function(e) {

      var c = e.target.result;

      if (c && count < 50) {

        var w = c.value;

        var match = w.word.toLowerCase().includes(qLower) || (w.definition && w.definition.toLowerCase().includes(qLower));

        if (match && (lang === "all" || w.language === lang)) {

          results.push(Object.assign({ id: c.key }, w));

          count++;

        }

        c.continue();

      } else {

        resolve({ results: results, detected_language: lang });

      }

    };

  });

}



// --- Favorites ---

async function getFavorites(groupId) {

  var favs = [];

  var store = tx("favorites");

  return new Promise(function(resolve) {

    store.openCursor().onsuccess = async function(e) {

      var c = e.target.result;

      if (!c) { resolve(favs); return; }

      var f = c.value;

      if (!groupId || f.group_id === groupId) {

        var w = await promisify(tx("words").get(f.word_id));

        if (w) {

          var g = f.group_id ? await promisify(tx("groups").get(f.group_id)) : null;

          favs.push(Object.assign({ id: f.word_id, fav_id: c.key, favorited_at: f.created_at, group_id: f.group_id, group_name: g ? g.name : "\u672a\u5206\u7ec4" }, w));

        }

      }

      c.continue();

    };

  });

}



async function addFavorite(wordId, groupId) {

  var favStore = tx("favorites", "readwrite");

  var existing = await promisify(favStore.index("word_id").get(wordId));

  if (existing) throw new Error("already favorited");

  favStore.add({ word_id: wordId, group_id: groupId || null, created_at: new Date().toISOString() });

  return { success: true };

}



async function removeFavorite(wordId) {

  var store = tx("favorites", "readwrite");

  var existing = await promisify(store.index("word_id").getKey(wordId));

  if (existing) store.delete(existing);

  return { success: true };

}



async function updateFavoriteGroup(wordId, groupId) {

  var store = tx("favorites", "readwrite");

  var key = await promisify(store.index("word_id").getKey(wordId));

  if (!key) throw new Error("not found");

  var fav = await promisify(store.get(key));

  fav.group_id = groupId;

  store.put(fav, key);

  return { success: true };

}



// --- Groups ---

async function getGroups() {

  var result = [];

  var store = tx("groups");

  return new Promise(function(resolve) {

    store.openCursor().onsuccess = function(e) {

      var c = e.target.result;

      if (!c) { resolve(result); return; }

      result.push(Object.assign({ id: c.key }, c.value));

      c.continue();

    };

  });

}



async function createGroup(name) {

  return promisify(tx("groups", "readwrite").add({ name: name, created_at: new Date().toISOString() }));

}



async function deleteGroup(groupId) {

  var t = DB.transaction(["groups", "favorites"], "readwrite");

  t.objectStore("groups").delete(groupId);

  var fs = t.objectStore("favorites");

  fs.openCursor().onsuccess = function(e) {

    var c = e.target.result;

    if (c && c.value.group_id === groupId) { c.update(Object.assign({}, c.value, { group_id: null })); c.continue(); }

  };

  return new Promise(function(resolve) { t.oncomplete = resolve; });

}



async function renameGroup(groupId, name) {

  var store = tx("groups", "readwrite");

  var g = await promisify(store.get(groupId));

  g.name = name;

  store.put(g, groupId);

  return g;

}



// --- Checkin ---

async function getCheckinToday() {

  var today = new Date().toISOString().slice(0, 10);

  var checkins = [];

  var store = tx("checkins");

  var cursor = store.openCursor(null, "prev");

  var todayExists = false;

  return new Promise(function(resolve) {

    cursor.onsuccess = function(e) {

      var c = e.target.result;

      if (c) { checkins.push(c.value.checkin_date); c.continue(); }

      else {

        todayExists = checkins.includes(today);

        var streak = 0;

        var d = new Date();

        for (var i = 0; i < checkins.length; i++) {

          var expected = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i).toISOString().slice(0, 10);

          if (checkins.includes(expected)) streak++;

          else break;

        }

        resolve({ checked_in: todayExists, date: today, streak: streak, today_learned: 0 });

      }

    };

  });

}



async function doCheckin() {

  var today = new Date().toISOString().slice(0, 10);

  var store = tx("checkins", "readwrite");

  var existing = await promisify(store.index("date").get(today));

  if (existing) throw new Error("already checked in");

  store.add({ checkin_date: today });

  return { success: true, date: today };

}



// --- Reviews (SM-2) ---

var SM2_EASE_MIN = 1.3;



async function getDueReviews() {

  var today = new Date().toISOString().slice(0, 10);

  var results = [];

  var store = tx("reviews");

  return new Promise(function(resolve) {

    store.openCursor().onsuccess = async function(e) {

      var c = e.target.result;

      if (!c) { resolve(results); return; }

      var r = c.value;

      if (r.next_review_date && r.next_review_date <= today && r.last_review_date) {

        var w = await promisify(tx("words").get(r.word_id));

        if (w) results.push(Object.assign({ id: c.key, word_id: r.word_id }, w, r));

      }

      c.continue();

    };

  });

}



async function rateWord(wordId, rating) {

  var today = new Date().toISOString().slice(0, 10);

  var store = tx("reviews", "readwrite");

  var key = await promisify(store.index("word_id").getKey(wordId));

  var r = key ? await promisify(store.get(key)) : { word_id: wordId, ease_factor: 2.5, interval_days: 0, repetitions: 0 };

  

  var ef = r.ease_factor, reps = r.repetitions, interval = r.interval_days;

  if (rating === "forgot") { reps = 0; interval = 0; ef = Math.max(SM2_EASE_MIN, ef - 0.2); }

  else if (rating === "hazy") { reps++; interval = reps <= 1 ? 1 : Math.max(1, Math.floor(interval * 1.2)); ef = Math.max(SM2_EASE_MIN, ef - 0.15); }

  else { reps++; if (reps === 1) interval = 1; else if (reps === 2) interval = 3; else interval = Math.max(1, Math.floor(interval * ef)); ef = Math.max(SM2_EASE_MIN, ef + 0.1); }

  

  var nextDate = new Date(Date.now() + interval * 86400000).toISOString().slice(0, 10);

  var updated = { word_id: wordId, ease_factor: Math.round(ef*100)/100, interval_days: interval, repetitions: reps, next_review_date: nextDate, last_review_date: today, last_rating: rating };

  

  if (key) store.put(updated, key);

  else store.add(updated);

  

  return Object.assign({ success: true, rating: rating, interval_days: interval, next_review_date: nextDate }, updated);

}



// --- Settings ---

async function getSetting(key) {

  var store = tx("settings");

  var result = await promisify(store.get(key));

  return result ? result.value : null;

}



async function setSetting(key, value) {

  tx("settings", "readwrite").put({ key: key, value: String(value) });

}



// --- Init ---

async function initApp(onProgress) {

  if (onProgress) onProgress(0, "初始化数据库...");

  await openDB();

  try {

    if (onProgress) onProgress(0.1, "正在加载词典...");

    var resp = await fetch("words.json");

    if (onProgress) onProgress(0.3, "下载完成...");

    var words = await resp.json();

    if (onProgress) onProgress(0.4, "正在导入数据...");

    var count = await importWords(words);

    if (onProgress) onProgress(0.9, "已导入 " + count + " 个单词");

    console.log("Imported " + count + " words");

  } catch(e) {

    console.log("Words already loaded or error:", e.message);

  }

  if (onProgress) onProgress(1.0, "完成!");

}



// Expose for boot

window.initStandalone = initApp;




// Export API interface compatible with original app



var API = {

  search: async function(q, lang) {

    var hasArabic = /[\u0600-\u06FF]/.test(q);

    lang = lang === "auto" ? (hasArabic ? "ar" : "nl") : lang;

    var results = [], qLower = q.toLowerCase(), count = 0;

    var store = tx("words");

    return new Promise(function(resolve) {

      store.openCursor().onsuccess = function(e) {

        var c = e.target.result;

        if (c && count < 50) {

          var w = c.value;

          var match = w.word.toLowerCase().includes(qLower) || (w.definition && w.definition.toLowerCase().includes(qLower));

          if (match && (lang === "all" || w.language === lang)) {

            results.push({ id: c.key, word: w.word, language: w.language, root: w.root, part_of_speech: w.part_of_speech, definition: w.definition, example_sentence: "", example_translation: "", created_at: "" });

            count++;

          }

          c.continue();

        } else { resolve({ results: results, detected_language: lang }); }

      };

    });

  },



  getWord: async function(id) {

    var w = await promisify(tx("words").get(Number(id)));

    if (!w) throw new Error("not found");

    var r = { id: Number(id), word: w.word, language: w.language, root: w.root, part_of_speech: w.part_of_speech, definition: w.definition, example_sentence: "", example_translation: "", created_at: "" };

    try {

      var favKey = await promisify(tx("favorites").index("word_id").getKey(Number(id)));

      r.is_favorited = !!favKey;

      if (favKey) {

        var fav = await promisify(tx("favorites").get(favKey));

        r.fav_group_id = fav.group_id;

      }

      var revKey = await promisify(tx("reviews").index("word_id").getKey(Number(id)));

      if (revKey) {

        var rev = await promisify(tx("reviews").get(revKey));

        r.review = rev;

      } else { r.review = null; }

    } catch(e) { r.is_favorited = false; r.review = null; }

    r.related = [];

    return r;

  },



  getFavorites: async function(groupId) {

    var favs = [];

    return new Promise(function(resolve) {

      tx("favorites").openCursor().onsuccess = async function(e) {

        var c = e.target.result;

        if (!c) { resolve(favs); return; }

        var f = c.value;

        if (!groupId || f.group_id == groupId) {

          var w = await promisify(tx("words").get(f.word_id));

          if (w) {

            var g = f.group_id ? await promisify(tx("groups").get(f.group_id)) : null;

            favs.push({

              id: f.word_id, word: w.word, language: w.language, root: w.root,

              part_of_speech: w.part_of_speech, definition: w.definition,

              example_sentence: "", example_translation: "", created_at: "",

              fav_id: c.key, favorited_at: f.created_at || "",

              group_id: f.group_id, group_name: g ? g.name : "\u672a\u5206\u7ec4"

            });

          }

        }

        c.continue();

      };

    });

  },



  addFavorite: async function(wordId, groupId) {

    var store = tx("favorites", "readwrite");

    var existing = await promisify(store.index("word_id").get(wordId));

    if (existing) return { error: "Already favorited", fav_id: existing.id };

    var now = new Date().toISOString();

    store.add({ word_id: Number(wordId), group_id: groupId || null, created_at: now });

    try {

      var revStore = tx("reviews", "readwrite");

      var revExisting = await promisify(revStore.index("word_id").getKey(Number(wordId)));

      if (!revExisting) {

        revStore.add({ word_id: Number(wordId), ease_factor: 2.5, interval_days: 0, repetitions: 0, next_review_date: new Date().toISOString().slice(0,10) });

      }

    } catch(e) {}

    return { success: true, message: "Word favorited" };

  },



  updateFavorite: async function(wordId, groupId) {

    var store = tx("favorites", "readwrite");

    var key = await promisify(store.index("word_id").getKey(Number(wordId)));

    if (!key) return { error: "Not favorited" };

    var fav = await promisify(store.get(key));

    fav.group_id = groupId || null;

    store.put(fav, key);

    return { success: true };

  },



  removeFavorite: async function(wordId) {

    var store = tx("favorites", "readwrite");

    var key = await promisify(store.index("word_id").getKey(Number(wordId)));

    if (key) store.delete(key);

    return { success: true, message: "Favorite removed" };

  },



  getGroups: async function() {

    var groups = [];

    await new Promise(function(resolve) {

      tx("groups").openCursor().onsuccess = function(e) {

        var c = e.target.result;

        if (!c) resolve();

        else { groups.push({ id: c.key, name: c.value.name, created_at: c.value.created_at || "" }); c.continue(); }

      };

    });

    for (var i = 0; i < groups.length; i++) {

      var cnt = 0;

      await new Promise(function(resolve) {

        tx("favorites").openCursor().onsuccess = function(e) {

          var c = e.target.result;

          if (!c) resolve();

          else { if (c.value.group_id == groups[i].id) cnt++; c.continue(); }

        };

      });

      groups[i].word_count = cnt;

    }

    return groups;

  },



  createGroup: async function(name) {

    var now = new Date().toISOString();

    var id = await promisify(tx("groups", "readwrite").add({ name: name, created_at: now }));

    return { id: id, name: name, created_at: now, word_count: 0 };

  },



  deleteGroup: async function(groupId) {

    var t = DB.transaction(["groups", "favorites"], "readwrite");

    t.objectStore("groups").delete(Number(groupId));

    return new Promise(function(resolve) {

      t.objectStore("favorites").openCursor().onsuccess = function(e) {

        var c = e.target.result;

        if (c && c.value.group_id == groupId) { c.value.group_id = null; c.update(c.value); c.continue(); }

        else if (c) c.continue();

        else resolve({ success: true });

      };

    });

  },



  renameGroup: async function(groupId, name) {

    var store = tx("groups", "readwrite");

    var g = await promisify(store.get(Number(groupId)));

    if (!g) return { error: "Not found" };

    g.name = name;

    store.put(g, Number(groupId));

    return { id: Number(groupId), name: name, created_at: g.created_at };

  },



  getPlanStats: async function() {

    var today = new Date().toISOString().slice(0, 10);

    var dueCount = 0, newCount = 0, todayDone = 0;

    await new Promise(function(resolve) {

      tx("reviews").openCursor().onsuccess = function(e) {

        var c = e.target.result;

        if (!c) resolve();

        else {

          var r = c.value;

          if (r.last_review_date && r.next_review_date && r.next_review_date <= today) dueCount++;

          if (r.last_review_date == today) todayDone++;

          c.continue();

        }

      };

    });

    await new Promise(function(resolve) {

      tx("favorites").openCursor().onsuccess = async function(e) {

        var c = e.target.result;

        if (!c) resolve();

        else {

          var revKey = await promisify(tx("reviews").index("word_id").getKey(c.value.word_id));

          if (!revKey) newCount++;

          c.continue();

        }

      };

    });

    var limitVal = await getSetting("daily_word_limit");

    var limit = Number(limitVal) || 20;

    return {

      due_reviews: dueCount, new_words: newCount, today_learned: todayDone,

      daily_limit: limit, remaining_new: Math.max(0, limit - todayDone)

    };

  },



  getTodayPlans: async function() { return []; },

  createPlan: async function() { return {}; },

  deletePlan: async function() { return { success: true }; },



  getDueReviews: async function() {

    var today = new Date().toISOString().slice(0, 10);

    var results = [];

    return new Promise(function(resolve) {

      tx("reviews").openCursor().onsuccess = async function(e) {

        var c = e.target.result;

        if (!c) resolve(results);

        else {

          var r = c.value;

          if (r.next_review_date && r.next_review_date <= today && r.last_review_date) {

            var w = await promisify(tx("words").get(r.word_id));

            if (w) results.push(Object.assign({

              id: c.key, word: w.word, language: w.language, root: w.root,

              part_of_speech: w.part_of_speech, definition: w.definition,

              example_sentence: "", example_translation: ""

            }, r));

          }

          c.continue();

        }

      };

    });

  },



  getNewReviews: async function(limit) {

    var results = [], lmt = limit || 10, cnt = 0;

    return new Promise(function(resolve) {

      tx("favorites").openCursor(null, "prev").onsuccess = async function(e) {

        var c = e.target.result;

        if (!c || cnt >= lmt) resolve(results);

        else {

          var revKey = await promisify(tx("reviews").index("word_id").getKey(c.value.word_id));

          if (!revKey) {

            var w = await promisify(tx("words").get(c.value.word_id));

            if (w) { results.push(Object.assign({ id: c.value.word_id, review_id: null, next_review_date: null, word: w.word, language: w.language, root: w.root, part_of_speech: w.part_of_speech, definition: w.definition, example_sentence: "", example_translation: "" })); cnt++; }

          }

          c.continue();

        }

      };

    });

  },



  rateWord: async function(wordId, rating) {

    var today = new Date().toISOString().slice(0, 10);

    var store = tx("reviews", "readwrite");

    var key = await promisify(store.index("word_id").getKey(Number(wordId)));

    var r = key ? await promisify(store.get(key)) : { word_id: Number(wordId), ease_factor: 2.5, interval_days: 0, repetitions: 0 };

    var ef = r.ease_factor, reps = r.repetitions, interval = r.interval_days;

    if (rating === "forgot") { reps = 0; interval = 0; ef = Math.max(1.3, ef - 0.2); }

    else if (rating === "hazy") { reps++; interval = reps <= 1 ? 1 : Math.max(1, Math.floor(interval * 1.2)); ef = Math.max(1.3, ef - 0.15); }

    else { reps++; if (reps === 1) interval = 1; else if (reps === 2) interval = 3; else interval = Math.max(1, Math.floor(interval * ef)); ef = Math.max(1.3, ef + 0.1); }

    var nextDate = new Date(Date.now() + interval * 86400000).toISOString().slice(0, 10);

    var updated = { word_id: Number(wordId), ease_factor: Math.round(ef*100)/100, interval_days: interval, repetitions: reps, next_review_date: nextDate, last_review_date: today, last_rating: rating };

    if (key) store.put(updated, key); else store.add(updated);

    return { success: true, rating: rating, interval_days: interval, ease_factor: Math.round(ef*100)/100, repetitions: reps, next_review_date: nextDate };

  },



  getCheckin: async function() {

    var today = new Date().toISOString().slice(0, 10);

    var dates = [];

    await new Promise(function(resolve) {

      tx("checkins").openCursor(null, "prev").onsuccess = function(e) {

        var c = e.target.result;

        if (!c) resolve();

        else { dates.push(c.value.checkin_date); c.continue(); }

      };

    });

    var streak = 0, todayD = new Date();

    for (var i = 0; i < dates.length; i++) {

      var expected = new Date(todayD.getFullYear(), todayD.getMonth(), todayD.getDate() - i).toISOString().slice(0, 10);

      if (dates.includes(expected)) streak++; else break;

    }

    return { checked_in: dates.includes(today), date: today, streak: streak, today_learned: 0 };

  },



  doCheckin: async function(count) {

    var today = new Date().toISOString().slice(0, 10);

    var store = tx("checkins", "readwrite");

    var existing = await promisify(store.index("date").get(today));

    if (existing) return { error: "Already checked in today" };

    store.add({ checkin_date: today, created_at: new Date().toISOString() });

    return { success: true, date: today, streak: 0, today_learned: count || 0 };

  },



  getCalendar: async function(month) {

    if (!month) month = new Date().toISOString().slice(0, 7);

    var dates = [];

    return new Promise(function(resolve) {

      tx("checkins").openCursor().onsuccess = function(e) {

        var c = e.target.result;

        if (!c) resolve({ month: month, dates: dates });

        else {

          if (c.value.checkin_date.startsWith(month)) dates.push(c.value.checkin_date);

          c.continue();

        }

      };

    });

  },



  getSetting: async function(key) {

    var val = await promisify(tx("settings").get(key));

    return { key: key, value: val ? val.value : null };

  },



  setSetting: async function(key, value) {

    tx("settings", "readwrite").put({ key: key, value: String(value) });

    return { key: key, value: String(value) };

  },



  addWord: async function(data) {

    var id = await promisify(tx("words", "readwrite").add({

      word: data.word, language: data.language || "nl",

      root: data.root || "", part_of_speech: data.part_of_speech || "",

      definition: data.definition || ""

    }));

    return { id: id, word: data.word, language: data.language || "nl" };

  },



  exportData: async function() {

    var result = { version: "1.0", exported_at: new Date().toISOString(), data: { words: [], favorites: [], groups: [], reviews: [], checkins: [], plans: [], settings: {} } };

    await new Promise(function(resolve) { tx("words").openCursor().onsuccess = function(e) { var c = e.target.result; if (c) { c.value.id = c.key; result.data.words.push(c.value); c.continue(); } else resolve(); }; });

    await new Promise(function(resolve) { tx("favorites").openCursor().onsuccess = function(e) { var c = e.target.result; if (c) { c.value.id = c.key; result.data.favorites.push(c.value); c.continue(); } else resolve(); }; });

    await new Promise(function(resolve) { tx("groups").openCursor().onsuccess = function(e) { var c = e.target.result; if (c) { c.value.id = c.key; result.data.groups.push(c.value); c.continue(); } else resolve(); }; });

    await new Promise(function(resolve) { tx("reviews").openCursor().onsuccess = function(e) { var c = e.target.result; if (c) { c.value.id = c.key; result.data.reviews.push(c.value); c.continue(); } else resolve(); }; });

    await new Promise(function(resolve) { tx("checkins").openCursor().onsuccess = function(e) { var c = e.target.result; if (c) { c.value.id = c.key; result.data.checkins.push(c.value); c.continue(); } else resolve(); }; });

    await new Promise(function(resolve) { tx("settings").openCursor().onsuccess = function(e) { var c = e.target.result; if (c) { result.data.settings[c.value.key] = c.value.value; c.continue(); } else resolve(); }; });

    return result;

  },



  importData: async function(payload) {

    return { success: true };

  },



  batchCreateReviews: async function(wordIds) {

    var today = new Date().toISOString().slice(0, 10);

    var store = tx("reviews", "readwrite");

    for (var i = 0; i < wordIds.length; i++) {

      var key = await promisify(store.index("word_id").getKey(Number(wordIds[i])));

      if (key) {

        var r = await promisify(store.get(key));

        if (!r.last_review_date) { r.next_review_date = today; store.put(r, key); }

      } else {

        store.add({ word_id: Number(wordIds[i]), ease_factor: 2.5, interval_days: 0, repetitions: 0, next_review_date: today });

      }

    }

    return { created: wordIds.length };

  }

};









async function doSearch() {

  var q = $("#search-input").value.trim();

  if (!q) return;

  try {

    var d = await API.search(q);

    S.results = d.results;

    renderResults(d.results);

  } catch(e) { toast("\u641c\u7d22\u5931\u8d25"); }

}



function renderResults(results) {

  var c = $("#search-results");

  if (!results || !results.length) {

    c.innerHTML = '<div style="text-align:center;padding:40px;color:#aaa">\u6ca1\u6709\u627e\u5230\u76f8\u5173\u5355\u8bcd</div>';

    return;

  }

  c.innerHTML = results.map(function(w) {

    return '<div class="word-card-item" onclick="showWordOverlay(' + w.id + ')">' +

      '<div class="word-card-left">' +

        '<span class="word-card-word" lang="' + esc(w.language) + '">' + esc(w.word) + '</span>' +

        '<span class="word-card-def">' + esc(w.definition || "") + '</span>' +

      '</div>' +

      '<span class="word-card-lang">' + (w.language === "ar" ? "AR" : "NL") + '</span>' +

    '</div>';

  }).join("");

}



// ===== Word Detail Overlay =====

function showWordOverlay(id) {

  S.currentWordId = id;

  $("#word-overlay").classList.remove("hidden");

  renderWordDetail(id);

}



function closeWordOverlay() {

  $("#word-overlay").classList.add("hidden");

  S.currentWordId = null;

}



async function renderWordDetail(id) {

  try {

    var w = await API.getWord(id);

    S.currentWordData = w;

    var lang = w.language || "";

    $("#wo-word").textContent = w.word || "";

    $("#wo-word").setAttribute("lang", lang);

    $("#wo-lang").textContent = lang === "ar" ? "AR" : "NL";

    $("#wo-pos").textContent = w.part_of_speech || "\u8bcd\u6027";

    $("#wo-def").textContent = w.definition || "";

    var exampleHtml = "";

    if (w.example_sentence) {

      exampleHtml += '<div class="example-orig">' + esc(w.example_sentence) + '</div>';

      if (w.example_translation) {

        exampleHtml += '<div class="example-trans">' + esc(w.example_translation) + '</div>';

      }

    }

    $("#wo-example").innerHTML = exampleHtml || "";

    if (w.root) {

      $("#wo-root").textContent = "\u8bcd\u6839: " + w.root;

    } else {

      $("#wo-root").textContent = "";

    }

    var heartBtn = $("#wo-fav-btn");

    if (w.is_favorited) {

      heartBtn.classList.add("active");

      S.currentFavGroupId = w.fav_group_id;

    } else {

      heartBtn.classList.remove("active");

      S.currentFavGroupId = null;

    }

    if (w.review && w.review.last_review_date) {

      $("#wo-review-info").textContent =

        "\u4e0a\u6b21\u590d\u4e60: " + w.review.last_review_date +

        " | \u95f4\u9694: " + (w.review.interval_days || 0) + " \u5929" +

        " | \u91cd\u590d: " + (w.review.repetitions || 0) + " \u6b21" +

        (w.review.next_review_date ? " | \u4e0b\u6b21: " + w.review.next_review_date : "");

    } else {

      $("#wo-review-info").textContent = "";

    }

    if (w.related && w.related.length > 0) {

      var relHtml = '<div class="wo-related-title">\u540c\u6839\u8bcd</div>';

      relHtml += w.related.map(function(rw) {

        return '<div class="wo-related-item" onclick="closeWordOverlay();showWordOverlay(' + rw.id + ')">' +

          '<span class="rel-word">' + esc(rw.word) + '</span>' +

          '<span class="rel-def">' + esc(rw.definition || "") + '</span>' +

        '</div>';

      }).join("");

      $("#wo-related").innerHTML = relHtml;

    } else {

      $("#wo-related").innerHTML = "";

    }

  } catch(e) {

    toast("\u52a0\u8f7d\u5355\u8bcd\u8be6\u60c5\u5931\u8d25");

  }

}



// ===== Favorite with Group Selection =====

function openFavGroupDialog() {

  if (!S.currentWordId) return;

  // If already favorited, unfavorite directly

  if (S.currentWordData && S.currentWordData.is_favorited) {

    unfavoriteCurrentWord();

    return;

  }

  loadFavGroupList();

  $("#fav-group-dialog").classList.remove("hidden");

}



async function unfavoriteCurrentWord() {

  if (!S.currentWordId) return;

  try {

    var res = await API.removeFavorite(S.currentWordId);

    if (res.success) {

      toast("已取消收藏");

      S.currentWordData.is_favorited = false;

      S.currentWordData.fav_group_id = null;

      $("#wo-fav-btn").classList.remove("active");

    }

  } catch(e) {

    toast("操作失败");

  }

}



function closeFGD() {

  $("#fav-group-dialog").classList.add("hidden");

}



async function loadFavGroupList() {

  try {

    var groups = await API.getGroups();

    S.groups = groups || [];

    var list = $("#fav-group-list");

    var html = '<div class="group-list-item group-list-default" onclick="selectFavGroup(null)">' +

      '<span class="group-list-name">\ud83d\udcc1 \u9ed8\u8ba4\u5206\u7ec4</span></div>';

    S.groups.forEach(function(g) {

      html += '<div class="group-list-item" onclick="selectFavGroup(' + g.id + ')">' +

        '<span class="group-list-name">\ud83d\udcc1 ' + esc(g.name) + '</span>' +

        '<span class="group-list-count">' + (g.word_count || 0) + '\u8bcd</span></div>';

    });

    list.innerHTML = html;

    $("#fav-new-group-name").value = "";

  } catch(e) {}

}



async function selectFavGroup(groupId) {

  try {

    var res;

    if (S.currentWordData && S.currentWordData.is_favorited) {

      res = await API.updateFavorite(S.currentWordId, groupId);

    } else {

      res = await API.addFavorite(S.currentWordId, groupId);

    }

    if (res.success) {

      closeFGD();

      toast(groupId ? "\u6536\u85cf\u6210\u529f" : "\u5df2\u6536\u85cf\u5230\u9ed8\u8ba4\u5206\u7ec4");

      S.currentWordData.is_favorited = true;

      S.currentWordData.fav_group_id = groupId;

      $("#wo-fav-btn").classList.add("active");

    } else if (res.error && res.error.indexOf("Already") >= 0) {

      res = await API.updateFavorite(S.currentWordId, groupId);

      if (res.success) { toast("\u5df2\u79fb\u52a8\u5230\u65b0\u5206\u7ec4"); }

      closeFGD();

    } else {

      toast("\u64cd\u4f5c\u5931\u8d25");

      closeFGD();

    }

  } catch(e) {

    toast("\u64cd\u4f5c\u5931\u8d25");

  }

}



async function createFavGroup() {

  var name = $("#fav-new-group-name").value.trim();

  if (!name) return;

  try {

    var g = await API.createGroup(name);

    if (g.id) { await selectFavGroup(g.id); }

  } catch(e) { toast("\u521b\u5efa\u5931\u8d25"); }

}



async function deleteGroup(groupId) {

  if (!confirm("\u786e\u5b9a\u5220\u9664\u8be5\u5206\u7ec4\uff1f\u5206\u7ec4\u5185\u7684\u5355\u8bcd\u4f1a\u79fb\u5230\u300c\u672a\u5206\u7ec4\u300d")) return;

  try {

    await API.deleteGroup(groupId);

    toast("\u5206\u7ec4\u5df2\u5220\u9664");

    loadFavorites();

  } catch(e) { toast("\u5220\u9664\u5931\u8d25"); }

}



async function renameGroup(groupId) {

  var group = S.groups.find(function(g) { return g.id === groupId; });

  var newName = prompt("\u8f93\u5165\u65b0\u540d\u79f0", group ? group.name : "");

  if (!newName || !newName.trim()) return;

  try {

    await API.renameGroup(groupId, newName.trim());

    toast("\u5206\u7ec4\u5df2\u91cd\u547d\u540d");

    loadFavorites();

  } catch(e) { toast("\u91cd\u547d\u540d\u5931\u8d25"); }

}



// ===== Favorites Page =====

async function loadFavorites() {

  try {

    var activeChip = $("#fav-groups-bar .group-chip.active");

    var groupId = activeChip ? activeChip.dataset.groupId : "";

    var favs = await API.getFavorites(groupId || undefined);

    S.favs = favs || [];

    $("#fav-count").textContent = S.favs.length;

    renderFavorites();

    renderGroupChips();

  } catch(e) {}

}



async function renderGroupChips() {

  try {

    var groups = await API.getGroups();

    S.groups = groups || [];

    var bar = $("#fav-groups-bar");

    var html = '<button class="group-chip active" data-group-id="" onclick="filterFavorites(null, this)">全部</button>';

    S.groups.forEach(function(g) {

      var safeName = esc(g.name).replace(/'/g, "&#39;");

      html += '<span class="group-chip" data-group-id="' + g.id + '" onclick="filterFavorites(' + g.id + ', this)"><span class="group-chip-name">' + safeName + '</span><span class="group-chip-actions"><span class="group-chip-edit" onclick="event.stopPropagation();renameGroup(' + g.id + ')" title="重命名">✎</span><span class="group-chip-del" onclick="event.stopPropagation();deleteGroup(' + g.id + ')" title="删除">×</span></span></span>';

    });

    html += '<button class="group-chip group-add-btn" id="fav-add-group-btn" onclick="showGroupDialog()">+ 新建</button>';

    bar.innerHTML = html;

  } catch(e) {}

}



async function filterFavorites(groupId, el) {

  $$("#fav-groups-bar .group-chip").forEach(function(c) { c.classList.remove("active"); });

  if (el) el.classList.add("active");

  try {

    var favs = await API.getFavorites(groupId || undefined);

    S.favs = favs || [];

    $("#fav-count").textContent = S.favs.length;

    renderFavorites();

  } catch(e) {}

}



function renderFavorites() {

  var list = $("#favorites-list");

  if (!S.favs.length) {

    list.innerHTML = '<div style="text-align:center;padding:40px;color:#aaa">\u8fd8\u6ca1\u6709\u6536\u85cf\u7684\u5355\u8bcd</div>';

    return;

  }

  list.innerHTML = S.favs.map(function(f) {

    return '<div class="word-card-item" onclick="showWordOverlay(' + f.id + ')">' +

      '<div class="word-card-left">' +

        '<span class="word-card-word" lang="' + esc(f.language) + '">' + esc(f.word) + '</span>' +

        '<span class="word-card-def">' + esc(f.definition || "") + '</span>' +

      '</div>' +

      '<span class="word-card-lang">' + (f.group_name || "") + '</span>' +

    '</div>';

  }).join("");

}



// ===== Group Dialog =====

function showGroupDialog() {

  $("#group-name").value = "";

  $("#group-dialog").classList.remove("hidden");

}

function closeGD() { $("#group-dialog").classList.add("hidden"); }

async function createGroup() {

  var name = $("#group-name").value.trim();

  if (!name) return;

  try {

    await API.createGroup(name);

    closeGD();

    toast("分组已创建");

    loadFavorites();

  } catch(e) { toast("创建失败"); }

}



async function deleteGroup(groupId) {

  if (!confirm("确定删除该分组？分组内的单词会移到「未分组」")) return;

  try {

    await API.deleteGroup(groupId);

    toast("分组已删除");

    loadFavorites();

  } catch(e) { toast("删除失败"); }

}



async function renameGroup(groupId) {

  var group = S.groups.find(function(g) { return g.id === groupId; });

  var newName = prompt("输入新名称", group ? group.name : "");

  if (!newName || !newName.trim()) return;

  try {

    await API.renameGroup(groupId, newName.trim());

    toast("分组已重命名");

    loadFavorites();

  } catch(e) { toast("重命名失败"); }

}



// ===== Study Page =====

async function loadStudy() {

  try {

    var stats = await API.getPlanStats();

    $("#stat-due").textContent = stats.due_reviews || 0;

    $("#stat-new").textContent = stats.remaining_new || 0;

    $("#stat-done").textContent = stats.today_learned || 0;

    var total = stats.daily_limit || 20;

    var done = stats.today_learned || 0;

    $("#progress-text").textContent = done + "/" + total;

    $("#progress-fill").style.width = Math.min(100, done / total * 100) + "%";

    $("#daily-limit-input").value = total;

    if (stats.due_reviews > 0) {

      $("#status-icon").textContent = "\ud83d\udcd6";

      $("#status-text").textContent = "\u6709 " + stats.due_reviews + " \u4e2a\u5355\u8bcd\u5f85\u590d\u4e60";

    } else if (stats.remaining_new > 0) {

      $("#status-icon").textContent = "\ud83c\udd95";

      $("#status-text").textContent = "\u53ef\u4ee5\u5b66\u4e60 " + stats.remaining_new + " \u4e2a\u65b0\u8bcd";

    } else if (stats.today_learned >= total) {

      $("#status-icon").textContent = "\ud83c\udf89";

      $("#status-text").textContent = "\u4eca\u65e5\u76ee\u6807\u5df2\u5b8c\u6210!";

    } else {

      $("#status-icon").textContent = "\ud83c\udfaf";

      $("#status-text").textContent = "\u51c6\u5907\u5f00\u59cb\u5b66\u4e60";

    }

    loadTodayPlans();

  } catch(e) {}

}



async function loadTodayPlans() {

  try {

    var plans = await API.getTodayPlans();

    var container = $("#today-plans");

    if (!plans.length) {

      container.innerHTML = '<div style="font-size:13px;color:#aaa;padding:8px 0">\u6682\u65e0\u8ba1\u5212\uff0c\u8f93\u5165\u540d\u79f0\u6dfb\u52a0</div>';

      return;

    }

    container.innerHTML = plans.map(function(p) {

      var pct = p.total_words > 0 ? Math.round(p.reviewed_words / p.total_words * 100) : 0;

      return '<div class="plan-card">' +

        '<div>' +

          '<div class="plan-card-name">\ud83d\udcd7 ' + esc(p.word_book_name) + '</div>' +

          '<div class="plan-card-progress">' + p.reviewed_words + '/' + p.total_words + ' (' + pct + '%)</div>' +

        '</div>' +

        '<button class="plan-card-del" onclick="removePlan(' + p.id + ')">\u2715</button>' +

      '</div>';

    }).join("");

  } catch(e) {}

}



async function addPlan() {

  var name = $("#plan-book-input").value.trim();

  if (!name) { toast("\u8bf7\u8f93\u5165\u5355\u8bcd\u4e66\u540d\u79f0"); return; }

  try {

    var total = 0;

    var matchingGroup = S.groups.find(function(g) { return g.name === name; });

    if (matchingGroup) {

      var favs = await API.getFavorites(matchingGroup.id);

      total = favs ? favs.length : 0;

    } else {

      var allFavs = await API.getFavorites();

      total = allFavs ? allFavs.length : 0;

    }

    await API.createPlan(name, total, matchingGroup ? matchingGroup.id : null);

    $("#plan-book-input").value = "";

    toast("\u8ba1\u5212\u5df2\u521b\u5efa");

    loadTodayPlans();

  } catch(e) { toast("\u521b\u5efa\u5931\u8d25\uff0c\u53ef\u80fd\u5df2\u5b58\u5728"); }

}



async function removePlan(id) {

  try { await API.deletePlan(id); toast("\u5df2\u5220\u9664"); loadTodayPlans(); } catch(e) {}

}



async function saveDailyLimit() {

  var limit = parseInt($("#daily-limit-input").value) || 20;

  limit = Math.max(5, Math.min(200, limit));

  try {

    await API.setSetting("daily_word_limit", limit);

    toast("\u6bcf\u65e5\u4e0a\u9650: " + limit + " \u8bcd");

    loadStudy();

  } catch(e) {}

}



// ===== Study / Review Flow (with daily reinforcement) =====

async function startStudy() {

  try {

    var stats = await API.getPlanStats();

    var dueReviews = stats.due_reviews || 0;

    var remainingNew = stats.remaining_new || 0;

    var queue = [];

    if (dueReviews > 0) {

      var dueData = await API.getDueReviews();

      dueData.forEach(function(r) { r.is_new = false; queue.push(r); });

    }

    if (remainingNew > 0 && queue.length < (stats.daily_limit || 20)) {

      var newLimit = Math.min(remainingNew, (stats.daily_limit || 20) - queue.length);

      var newData = await API.getNewReviews(newLimit);

      newData.forEach(function(w) { w.is_new = true; queue.push(w); });

    }

    if (!queue.length) { toast("\u6ca1\u6709\u53ef\u5b66\u4e60\u7684\u5355\u8bcd"); return; }

    S.studyQueue = queue;

    queue.forEach(function(item) { item._done = false; item._reinforce = 0; });

    S.studyIndex = 0;

    S.studyStats = { total: queue.length, passed: 0 };

    S.studyRated = false;

    $("#study-overlay").classList.remove("hidden");

    showStudyWord();

  } catch(e) { toast("\u52a0\u8f7d\u5b66\u4e60\u5185\u5bb9\u5931\u8d25"); }

}



function showStudyWord() {

  while (S.studyIndex < S.studyQueue.length && S.studyQueue[S.studyIndex]._done) {

    S.studyIndex++;

  }

  if (S.studyIndex >= S.studyQueue.length) {

    var hasUndone = false;

    for (var i = 0; i < S.studyQueue.length; i++) {

      if (!S.studyQueue[i]._done) { hasUndone = true; break; }

    }

    if (hasUndone) { S.studyIndex = 0; return showStudyWord(); }

    finishStudy();

    return;

  }

  var item = S.studyQueue[S.studyIndex];

  S.studyRated = false;

  var p = S.studyStats.passed;

  var t = S.studyStats.total;

  $("#study-progress").textContent = p + "/" + t;

  $("#study-progress-fill").style.width = Math.round(p / t * 100) + "%";

  $("#study-lang").textContent = item.language === "ar" ? "AR" : "NL";

  $("#study-word").textContent = item.word || "";

  $("#study-word").setAttribute("lang", item.language || "");

  $("#study-pos").textContent = item.part_of_speech || "";

  $("#study-new-badge").classList.toggle("hidden", !item.is_new);

  if ((item._reinforce || 0) > 0) {

    $("#study-new-badge").textContent = "\u21bb \u5f3a\u5316\u4e2d (\u9700" + item._reinforce + "\u6b21\u8ba4\u8bc6)";

    $("#study-new-badge").classList.remove("hidden");

  }

  $("#study-definition").classList.add("hidden");

  $("#study-interval").classList.add("hidden");

  $("#study-reveal-btn").classList.add("hidden");

  $$(".rating-btn").forEach(function(b) { b.disabled = false; b.style.opacity = "1"; });

}



async function rateStudy(rating) {

  if (S.studyRated) return;

  S.studyRated = true;

  $$(".rating-btn").forEach(function(b) { b.disabled = true; b.style.opacity = "0.5"; });

  var item = S.studyQueue[S.studyIndex];

  var wordId = item.word_id || item.id;

  try {

    var result = await API.rateWord(wordId, rating);

    // Daily reinforcement logic

    if (rating === "forgot") {

      item._reinforce = 3;

      item._done = false;

    } else if (rating === "hazy") {

      if ((item._reinforce || 0) < 2) { item._reinforce = 2; }

      item._done = false;

    } else {

      if ((item._reinforce || 0) <= 0) {

        item._done = true;

        item._reinforce = 0;

        S.studyStats.passed++;

      } else {

        item._reinforce--;

        if (item._reinforce <= 0) { item._done = true; S.studyStats.passed++; }

      }

    }

    var sm2Days = result.interval_days || 0;

    if (item._done) {

      $("#study-interval").textContent = "\u2705 \u5df2\u8fbe\u6807 | " + sm2Days + " \u5929\u540e\u590d\u4e60";

    } else {

      $("#study-interval").textContent = "\u23f3 \u8fd8\u9700 " + item._reinforce + " \u6b21\u300c\u8ba4\u8bc6\u300d\u624d\u80fd\u8fbe\u6807 | " + sm2Days + " \u5929\u540e\u590d\u4e60";

    }

    $("#study-interval").classList.remove("hidden");

    $("#study-reveal-btn").classList.remove("hidden");

    $("#study-reveal-btn").textContent = "\ud83d\udc41 \u67e5\u770b\u91ca\u4e49";

    item._ratingResult = result;

    $("#study-progress").textContent = S.studyStats.passed + "/" + S.studyStats.total;

    $("#study-progress-fill").style.width = Math.round(S.studyStats.passed / S.studyStats.total * 100) + "%";

    try { await API.doCheckin(1); } catch(e) {}

  } catch(e) {

    toast("\u8bc4\u5206\u5931\u8d25");

    S.studyRated = false;

    $$(".rating-btn").forEach(function(b) { b.disabled = false; b.style.opacity = "1"; });

  }

}



async function revealDefinition() {

  var item = S.studyQueue[S.studyIndex];

  $("#study-def-text").textContent = item.definition || "";

  var exampleHtml = "";

  if (item.example_sentence) {

    exampleHtml += '<div class="example-orig">' + esc(item.example_sentence) + '</div>';

    if (item.example_translation) {

      exampleHtml += '<div class="example-trans">' + esc(item.example_translation) + '</div>';

    }

  }

  $(".study-example").innerHTML = exampleHtml;

  if (item.root) { $(".study-root").textContent = "\u8bcd\u6839: " + item.root; }

  else { $(".study-root").textContent = ""; }

  $("#study-definition").classList.remove("hidden");

  if (item._done) {

    $("#study-reveal-btn").textContent = "\u27a1 \u4e0b\u4e00\u4e2a\u5355\u8bcd";

  } else {

    $("#study-reveal-btn").textContent = "\u27a1 \u7ee7\u7eed\uff08\u8fd8\u9700" + item._reinforce + "\u6b21\uff09";

  }

  $("#study-reveal-btn").onclick = function() { moveToNextWord(); };

}



function moveToNextWord() {

  var item = S.studyQueue[S.studyIndex];

  if (!item._done) { S.studyQueue.push(item); }

  S.studyIndex++;

  S.studyRated = false;

  showStudyWord();

}



function finishStudy() {

  $("#study-overlay").classList.add("hidden");

  var p = S.studyStats.passed;

  var t = S.studyStats.total;

  $("#celebrate-count").textContent = p + "/" + t;

  $("#celebrate-overlay").classList.remove("hidden");

  setTimeout(function() {

    $("#celebrate-overlay").classList.add("hidden");

    loadStudy(); loadCheckin();

  }, 2500);

}



function closeStudyOverlay() {

  if (S.studyQueue && S.studyIndex < S.studyQueue.length) {

    if (confirm("\u786e\u5b9a\u9000\u51fa\u5b66\u4e60? \u5f53\u524d\u8fdb\u5ea6\u4f1a\u4fdd\u7559")) { finishStudy(); }

  } else { $("#study-overlay").classList.add("hidden"); }

}



// ===== Check-in =====

async function loadCheckin() {

  try {

    var r = await API.getCheckin();

    $("#streak-display").textContent = r.streak || 0;

    $("#checkin-text").textContent = "\u4eca\u65e5\u5df2\u5b66 " + (r.today_learned || 0) + " \u8bcd";

    var btn = $("#checkin-btn");

    if (r.checked_in) { btn.textContent = "\u2705 \u5df2\u7b7e\u5230"; btn.disabled = true; }

    else { btn.textContent = "\u4eca\u65e5\u7b7e\u5230"; btn.disabled = false; }

    renderCalendar();

  } catch(e) {}

}



async function doCheckin() {

  try {

    var r = await API.doCheckin(0);

    if (r.success) { toast("\ud83c\udf89 \u7b7e\u5230\u6210\u529f! \u8fde\u7eed " + r.streak + " \u5929"); loadCheckin(); }

  } catch(e) { toast("\u4eca\u5929\u5df2\u7ecf\u7b7e\u5230\u8fc7\u4e86"); }

}



async function renderCalendar() {

  var y = S.month.getFullYear(), m = String(S.month.getMonth() + 1).padStart(2, "0");

  $("#cal-label").textContent = y + "." + m;

  try { var d = await API.getCalendar(y + "-" + m); buildCalendar(y, parseInt(m), d.dates || []); } catch(e) {}

}



function buildCalendar(y, m, dates) {

  var grid = $("#cal-grid");

  grid.innerHTML = "";

  var firstDay = new Date(y, m - 1, 1).getDay();

  var daysInMonth = new Date(y, m, 0).getDate();

  var today = new Date();

  var todayStr = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");

  for (var i = 0; i < firstDay; i++) { grid.innerHTML += "<div></div>"; }

  for (var d = 1; d <= daysInMonth; d++) {

    var ds = y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");

    var cls = "cal-day";

    if (dates.indexOf(ds) >= 0) cls += " checked";

    if (ds === todayStr) cls += " today";

    grid.innerHTML += '<div class="' + cls + '">' + d + '</div>';

  }

}



$("#cal-prev").addEventListener("click", function() { S.month.setMonth(S.month.getMonth() - 1); renderCalendar(); });

$("#cal-next").addEventListener("click", function() { S.month.setMonth(S.month.getMonth() + 1); renderCalendar(); });



// ===== Vocab Page =====

async function loadVocab() {

  var q = $("#vocab-search").value.trim();

  try {

    var r = await API.search(q || "a", "all");

    var words = r.results || [];

    var list = $("#vocab-list");

    if (!words.length) { list.innerHTML = '<div style="text-align:center;padding:40px;color:#aaa">\u6682\u65e0\u5355\u8bcd</div>'; return; }

    list.innerHTML = words.slice(0, 50).map(function(w) {

      return '<div class="word-card-item" onclick="showWordOverlay(' + w.id + ')">' +

        '<div class="word-card-left">' +

          '<span class="word-card-word" lang="' + esc(w.language) + '">' + esc(w.word) + '</span>' +

          '<span class="word-card-def">' + esc(w.definition || "") + '</span>' +

        '</div>' +

        '<span class="word-card-lang">' + (w.language === "ar" ? "AR" : "NL") + '</span>' +

      '</div>';

    }).join("");

  } catch(e) {}

}



function clickCSV() { $("#csv-input").click(); }

function clickDI() { $("#data-input").click(); }



async function importCSV() {

  var file = $("#csv-input").files[0];

  if (!file) return;

  var mode = document.querySelector('input[name="import-mode"]:checked').value;

  $("#import-status").textContent = "\u5bfc\u5165\u4e2d...";

  try {

    if (mode === "replace") { await fetch("/api/data/reset", { method: "POST" }); }

    var fd = new FormData();

    fd.append("file", file);

    var r = await fetch("/api/words/import", { method: "POST", body: fd });

    var d = await r.json();

    $("#import-status").textContent = "\u2705 \u5bfc\u5165\u6210\u529f: " + d.imported + " \u8bcd";

    loadVocab();

  } catch(e) { $("#import-status").textContent = "\u274c \u5bfc\u5165\u5931\u8d25"; }

}



function exportWords() { window.open("/api/words/export", "_blank"); }



async function exportData() {

  try {

    var r = await API.exportData();

    var blob = new Blob([JSON.stringify(r, null, 2)], { type: "application/json" });

    var url = URL.createObjectURL(blob);

    var a = document.createElement("a");

    a.href = url;

    a.download = "lingua_backup_" + new Date().toISOString().slice(0, 10) + ".json";

    a.click();

    URL.revokeObjectURL(url);

    toast("\u5907\u4efd\u6210\u529f");

  } catch(e) { toast("\u5bfc\u51fa\u5931\u8d25"); }

}



async function importData() {

  var file = $("#data-input").files[0];

  if (!file) return;

  $("#data-status").textContent = "\u6062\u590d\u4e2d...";

  try {

    var text = await file.text();

    var data = JSON.parse(text);

    await API.importData(data);

    $("#data-status").textContent = "\u2705 \u6570\u636e\u6062\u590d\u6210\u529f!";

    toast("\u6570\u636e\u5df2\u6062\u590d");

    loadVocab(); loadStudy();

  } catch(e) { $("#data-status").textContent = "\u274c \u6062\u590d\u5931\u8d25"; }

}



// ===== Add Word Dialog =====

function showAddWordDialog() {

  $("#aw-word").value = "";

  $("#aw-root").value = "";

  $("#aw-pos").value = "";

  $("#aw-def").value = "";

  $("#aw-example").value = "";

  $("#aw-example-trans").value = "";

  $("#aw-status").textContent = "";

  $("#add-word-dialog").classList.remove("hidden");

}



function closeAddWordDialog() {

  $("#add-word-dialog").classList.add("hidden");

}



async function submitAddWord() {

  var word = $("#aw-word").value.trim();

  if (!word) { $("#aw-status").textContent = "\u8bf7\u8f93\u5165\u5355\u8bcd"; return; }

  $("#aw-status").textContent = "\u6dfb\u52a0\u4e2d...";

  var data = {

    word: word,

    language: $("#aw-lang").value,

    root: $("#aw-root").value.trim(),

    part_of_speech: $("#aw-pos").value.trim(),

    definition: $("#aw-def").value.trim(),

    example_sentence: $("#aw-example").value.trim(),

    example_translation: $("#aw-example-trans").value.trim()

  };

  try {

    var res = await API.addWord(data);

    if (res.id) {

      $("#aw-status").textContent = "\u2705 \u6dfb\u52a0\u6210\u529f: " + word;

      toast("\u5df2\u6dfb\u52a0: " + word);

      loadVocab();

      setTimeout(closeAddWordDialog, 1200);

    } else if (res.error) {

      $("#aw-status").textContent = "\u274c " + res.error;

    }

  } catch(e) {

    $("#aw-status").textContent = "\u274c \u6dfb\u52a0\u5931\u8d25";

  }

}



// ===== Init =====
document.addEventListener("DOMContentLoaded", function() {
  try {
    var p = document.querySelector("#plan-add-btn");
    if (p) p.addEventListener("click", addPlan);
    var pi = document.querySelector("#plan-book-input");
    if (pi) pi.addEventListener("keydown", function(e) { if (e.key === "Enter") addPlan(); });
    var sb = document.querySelector("#save-limit-btn");
    if (sb) sb.addEventListener("click", saveDailyLimit);
    if (typeof loadStudy === "function") loadStudy();
    if (typeof loadCheckin === "function") loadCheckin();
  } catch(e) {}
});
