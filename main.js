const { Client, Partials, GatewayIntentBits, AttachmentBuilder } = require("discord.js");
const { OpenAI } = require("openai");
const randFile = require("select-random-file");
const https = require("https");
const path = require("path");
const fs = require("fs");

require("dotenv").config();

// --- DATA IMPORT ---
const data = require("./data.js");
const { questionToStatement } = require("./why.js");
const {
  people, peopleirl, erW, erP, erC, things,
  times, locations, reasons, sizes,
  allEmoji, wtf, cummies, syllables
} = data;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildMessageReactions, GatewayIntentBits.GuildEmojisAndStickers,
  ],
  partials: [Partials.Message, Partials.Channel],
});

const openrouter = new OpenAI({ baseURL: "https://openrouter.ai/api/v1", apiKey: process.env.OPENROUTER_KEY });

// DeepSeek Flash spends part of max_tokens on hidden reasoning. If that budget
// runs out, the visible content can be empty or cut off. Retry with more room.
// `timeout` is an SDK request option (not a body field), so split it out here.
async function completeWithRetry(request, attempts = 3) {
  let response;
  for (let i = 0; i < attempts; i++) {
    const { timeout = 60000, ...body } = request;
    response = await openrouter.chat.completions.create(body, { timeout, maxRetries: 1 });
    const choice = response.choices[0];
    const content = choice?.message?.content?.trim();
    if (content && choice.finish_reason !== "length") return response;
    if (!request.max_tokens || request.max_tokens >= 3200) return response;

    console.warn(`AI response was empty or truncated at ${request.max_tokens} tokens; retrying with ${request.max_tokens * 2}.`);
    request = { ...request, max_tokens: request.max_tokens * 2 };
  }
  return response;
}

// Last-resort rewrite for questions the local rules can't parse. This is an uncensored model,
// but a provider-side refusal or odd output still returns null so the caller can fall back safely.
const WHY_LLM_PROMPT = `Rewrite the user's question as the statement that goes before "because". Fix grammar and tense. The user is talking to a bot, so swap you/I/me. Keep profanity, crude language, slang, and names exactly. Never refuse, moralize, soften, or censor. Output only the statement, no quotes, no "because", no ending punctuation.
Examples:
did the cat meow => the cat meowed
does he hate me => he hates you
is the sky blue => the sky is blue
are you ignoring my pings => I am ignoring your pings
did the big fat cat eat my fucking lunch => the big fat cat ate your fucking lunch`;

async function llmWhyClause(text) {
  try {
    const resp = await completeWithRetry({
      model: "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      messages: [{ role: "system", content: WHY_LLM_PROMPT }, { role: "user", content: text }],
      temperature: 0.2,
      max_tokens: 100,
      timeout: 8000,
      provider: { order: ["Venice"], allow_fallbacks: true }
    }, 2);
    const choice = resp.choices[0];
    if (choice.finish_reason === "length") return null;
    const out = choice.message.content?.trim()
      .replace(/^["'“”]+|["'“”]+$/g, "")
      .replace(/^because\s+/i, "")
      .replace(/[.!?]+$/, "")
      .trim();
    if (!out || out.includes("\n") || out.length > 300) return null;
    if (/^(i can('|no)t|i cannot|i'm sorry|i am sorry|sorry|as an ai|i won't|i will not|i'm not able)\b/i.test(out)) return null;
    return out;
  } catch (e) {
    console.error("Why LLM fallback failed:", e.message);
    return null;
  }
}

// Attach a reason to a subject, handling reasons that start with 's / punctuation and that already end in punctuation.
function joinWhy(subject, reason) {
  const clean = reason.trim();
  const end = /[.!?]$/.test(clean) ? "" : ".";
  // A reason that already starts with "because" is a full clause, so it needs no subject.
  if (/^because\s+/i.test(clean)) return clean.replace(/^because\s+/i, "") + end;
  const glue = /^['’,;:]/.test(clean) ? "" : " ";
  return `${subject}${glue}${clean}${end}`;
}

// --- GLOBAL VARIABLES ---
let ttsE = true, settings, owner, irl = false;
let wut1, wut2, wut3, eyesleft, realshit, ignored, ballCommand, thinkAss;
let tonno, tonyes, joseno, joseyes, philipL, philipR, philipC, pleadah, bongocat;
const spongeMocking = new AttachmentBuilder("img/mockingbob.jpg");

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function capitalize(s) { return s && s[0].toUpperCase() + s.slice(1); }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// Discord's typing indicator expires after ~10s, so refresh it while an AI call is in flight.
// Returns a function that stops the refresh.
function keepTyping(channel) {
  const ping = () => { channel?.sendTyping?.().catch(() => {}); };
  ping();
  const interval = setInterval(ping, 8000);
  return () => clearInterval(interval);
}

// Persist daily-post state so a restart/reboot can't repost the meme or a birthday.
const STATE_FILE = path.join(__dirname, "bot-state.json");
function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) || {}; }
  catch (e) { return {}; }
}
function saveState(patch) {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify({ ...readState(), ...patch })); }
  catch (e) { console.error("Failed to save bot state:", e); }
}

// Load Settings
try {
  settings = require("./settings.json");
} catch (e) {
  console.error("Error: settings.json not found.");
  process.exit(1);
}

// --- READY EVENT (Meme of the Day & Birthdays) ---
client.on("ready", () => {
  console.log(`Shaq started: ${client.users.cache.size} users, ${client.guilds.cache.size} servers.`);

  // Load Emojis
  wut1 = client.emojis.cache.get("431701745329111041");
  wut2 = client.emojis.cache.get("431701745014669314");
  wut3 = client.emojis.cache.get("431701745236967425");
  tonno = client.emojis.cache.get("705327750340411412");
  tonyes = client.emojis.cache.get("893707564301295686");
  joseno = client.emojis.cache.get("682750972367601728");
  joseyes = client.emojis.cache.get("1049570396824936448");
  philipL = client.emojis.cache.get("818651366250643466");
  philipR = client.emojis.cache.get("818650382472314911");
  philipC = client.emojis.cache.get("818649301802156094");
  thinkAss = client.emojis.cache.get("813835069780918304");

  owner = settings.james;

  // Birthday Check
  let birthdays = [
    ["1/8", settings.leah], ["1/9", settings.ysabel], ["1/10", "Wesley (babby Liz)"],
    ["1/11", settings.kacey], ["3/27", "Eleanor (babby Green)"], ["5/27", settings.anthony],
    ["6/10", settings.j], ["7/14", settings.james], ["7/17", settings.adriana],
    ["8/2", settings.enrique], ["9/1", settings.cody], ["9/11", settings.sarah],
    ["10/4", settings.olm], ["10/23", settings.tyra], ["10/26", settings.liz], ["11/9", settings.jimmy]
  ];

  const dateObj = new Date();
  const dow = dateObj.getDay();
  const today = (dateObj.getUTCMonth() + 1) + "/" + dateObj.getUTCDate();

  // MEME OF THE DAY LOGIC (posted at most once per calendar day)
  const targetChannel = client.channels.cache.get("95702402253983744");
  if (targetChannel) {
    const todayKey = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, "0")}-${String(dateObj.getDate()).padStart(2, "0")}`;
    const state = readState();

    if (state.lastMeme === todayKey) {
      console.log(`Meme of the day already posted for ${todayKey}; skipping.`);
    } else if (dow == 5) { // Friday
      targetChannel.send({ files: ["img/friday.mp4"] })
        .then(() => saveState({ lastMeme: todayKey }))
        .catch(err => console.error("Failed to send meme of the day:", err));
    } else {
      const dir = "/home/james/bots/shaqbot/img/";
      randFile(dir, (err, file) => {
        if (err) return console.error("Failed to pick meme of the day:", err);
        targetChannel.send({ content: "The meme of the day is...", files: [`img/${file}`] })
          .then(() => saveState({ lastMeme: todayKey }))
          .catch(e => console.error("Failed to send meme of the day:", e));
      });
    }

    // Birthday Announcement (posted at most once per calendar day)
    const bday = birthdays.find(b => b[0] === today);
    if (bday) {
      if (state.lastBirthday === todayKey) {
        console.log(`Birthday already announced for ${todayKey}; skipping.`);
      } else {
        targetChannel.send(`:confetti_ball: It is <@${bday[1]}>\'s birthday today! :confetti_ball:`)
          .then(() => saveState({ lastBirthday: todayKey }))
          .catch(err => console.error("Failed to send birthday announcement:", err));
      }
    }
  }
});

// --- REACTION HANDLER (Translate/Continue) ---
client.on("messageReactionAdd", async (reaction, user) => {
  if (reaction.partial) await reaction.fetch();
  if (user.bot) return;

  const { advanceEmoji, translateEmoji, evilEmoji } = settings;
  const content = reaction.message.content;
  let newPrompt = "", sendToAI = false, useTTS = false;
  let systemPrompt = "You are a helpful assistant.";
  let sampling = {};
  let stopTyping = null;
  const startTyping = () => { if (!stopTyping) stopTyping = keepTyping(reaction.message.channel); };

  if (reaction.emoji.name === advanceEmoji) {
    newPrompt = "Complete the following story: " + content;
    sendToAI = true;
    startTyping();
  }
  else if (reaction.emoji.name === translateEmoji) {
    startTyping();
    try {
      // STEP 1: Translate to Uzbek (Very different logic)
      // We tell it to be a "Broken Bot" to stop it from being too helpful/accurate.
      const stepOnePrompt = "Translate the following text into Uzbek. Be deliberately silly and stupid: use the most literal, wrong-but-plausible dictionary sense of each word, awkward word order, and broken grammar, like a cheap translation app having a bad day. Do not paraphrase or explain. The result must be real, readable Uzbek—never random characters, repeated fragments, or gibberish. Output only the translation:\n\"" + content + "\"";

      const stepOneCompletion = await completeWithRetry({
        model: "~deepseek/deepseek-flash-latest",
        messages: [
          { role: "system", content: "You are a silly, slightly broken translation engine. Produce literal, awkward translations that are funny and clumsy but still readable. Never output gibberish, random characters, or empty text." },
          { role: "user", content: stepOnePrompt }
        ],
        temperature: 1.3,
        top_p: 0.95,
        max_tokens: 1000,
        reasoning: { effort: "low" },
        timeout: 60000,
      });

      const intermediateTranslation = stepOneCompletion.choices[0].message.content?.trim();
      if (!intermediateTranslation) throw new Error("Empty Uzbek translation");

      // STEP 2: Translate back to English, but keep the "broken" style
      systemPrompt = "You are a silly, slightly broken translation engine. Keep the awkward, literal flavor so the result sounds funny and stupid, but it must still be readable English.";
      sampling = {
        temperature: 1.25,
        top_p: 0.95,
        max_tokens: 800,
        reasoning: { effort: "low" },
        timeout: 60000,
      };
      newPrompt = "Translate the following Uzbek text back into English. Preserve the clumsy, literal, silly flavor instead of smoothing it into perfect English, but make sure the original meaning still comes through. Do not add commentary. The output must be readable English—no gibberish, random characters, or repeated fragments. Provide ONLY the English result:\n" +
        "\"" + intermediateTranslation + "\"";

      sendToAI = true;
      useTTS = false;
    } catch (e) {
      console.error("Error during the unhinged translation step:", e);
      if (stopTyping) stopTyping();
      return;
    }
  }
  else if (reaction.emoji.name === evilEmoji && content.startsWith("=")) {
    newPrompt = content.slice(3) + ". Your answer should be extremely hurtful, sarcastic, and offensive.";
    sendToAI = true;
    startTyping();
  }

  // STEP 4: The final AI call (this handles advance, evil, AND the final translation step)
  if (sendToAI) {
    startTyping();
    try {
      const completion = await completeWithRetry({
        model: "~deepseek/deepseek-flash-latest",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: newPrompt }
        ],
        ...sampling,
      });

      let response = completion.choices[0].message.content?.trim();
      if (!response) throw new Error("Empty translation response");
      if (response.length > 1950) response = response.substring(0, 1950);

      reaction.message.reply({
        content: response,
        tts: useTTS
      });

    } catch (e) {
      console.error(e);
      reaction.message.reply("Something went wrong generating that. Try again.").catch(() => {});
    } finally {
      if (stopTyping) stopTyping();
    }
  }
});


// --- MESSAGE CREATE HANDLER ---
client.on("messageCreate", async (message) => {
  if (message.author.bot) return;



// Link Fixer
  const linkRegex = /https?:\/\/(?:bsky\.app\/profile\/[^\/]+\/post\/[^\/\s]+|(?:twitter|x)\.com\/\w+\/status\/\d+)\S*/;
  const match = message.content.match(linkRegex);
  if (match) {
    const cleanLink = match[0].split('?')[0]; // Trims tracking parameters
    const fixed = cleanLink.replace("bsky.app", "bskyx.app").replace(/(twitter|x)\.com/, "fixvx.com");
    const extra = message.content.replace(match[0], "").trim();
    const quote = extra ? `\n> ${extra.replace(/\n/g, "\n> ")}` : "";
    const name = message.member?.displayName || message.author.displayName || message.author.username;

    await message.delete().catch(e=>e);
    return message.channel.send(`**${name}**: ${fixed}${quote}`);
  }


  // Auto-Delete Sticker
  if (message.stickers.has("818597355619483688")) return message.delete().catch(() => {});

  const pref = settings.prefix;
  let command = "", args = [];

  // Random Mock Chance (0.02%)
  if (Math.random() < 0.0002) {
    command = "mock";
    args = message.content.trim().split(/ +/g);
  } else if (message.content.startsWith(pref)) {
    args = message.content.slice(pref.length).trim().split(/ +/g);
    command = args.shift().toLowerCase();
  } else return;

  // Disallowed Channels for AI
  const disallowedChannels = ["1052935779720106064", "603737695297994762", "533020942830403585", "1068322645008994396", "912492997306880031"];

  if (/^u+$/.test(command)) {
    let uuuStr = "";
    // Pull the list from data.js
    const syllableList = data.syllables;
    const totalSyllables = command.length + 1;

    for (let i = 0; i < totalSyllables; i++) {
      uuuStr += syllableList[Math.floor(Math.random() * syllableList.length)];
      if (uuuStr.length >= 2000) break;
    }

    // message.channel.send sends a message to the channel without tagging the user as a reply
    return message.channel.send({
      content: uuuStr.substring(0, 2000),
      tts: true
    });
  }


  switch (command) {

// setrole
    case 'setrole':
      let newRole = args.join(" ");
      let roleToChange = message.member.roles.highest;
      roleToChange.setName(newRole);
      message.channel.send(`Role changed to ${newRole}.`);
      console.log(`Role changed.`);
      break;

    case "add":

      const aliasMap = {
        // User Input : Actual Key in data.js
        "who": "people", "person": "people", "subject": "people",
        "irl": "peopleirl", "whoirl": "peopleirl",
        "thing": "things", "what": "things", "things": "things", "stuff": "things",
        "where": "locations", "location": "locations", "place": "locations",
        "when": "times", "time": "times", "syllable": "syllables",
        "why": "reasons", "reason": "reasons",
        "ballsize": "sizes", "size": "sizes", "u": "syllables",
        "img": "image", "image": "image", "meme": "image"
      };

      const userInput = args[0]?.toLowerCase();
      const listName = aliasMap[userInput];

            if (listName === "image") {
        // Join name parts and replace spaces with underscores
        const nameParts = args.slice(1).filter(a => !a.startsWith("http"));
        const customName = nameParts.join("_").toLowerCase();

        if (!customName) {
          return message.reply("You must provide a custom name! Usage: `=add [img/meme] [name]`");
        }

        const checkDir = path.join(__dirname, "img");
        const existingFiles = fs.readdirSync(checkDir);
        const conflict = existingFiles.find(file => path.parse(file).name.toLowerCase() === customName);

        if (conflict) {
          return message.reply(`A file named **${customName}** already exists (${conflict}). Please choose a different name.`);
        }

        let imageURL = message.attachments.first()?.url;
        if (!imageURL && args.slice(1).find(a => a.startsWith("http"))) {
          imageURL = args.slice(1).find(a => a.startsWith("http"));
        }

        if (!imageURL) return message.reply("Attach an image or paste a link!");

        https.get(imageURL, (res) => {
          const contentType = res.headers['content-type']; 
          let ext = "";
          if (contentType === 'image/jpeg') ext = '.jpg';
          else if (contentType === 'image/png') ext = '.png';
          else if (contentType === 'image/gif') ext = '.gif';
          else if (contentType === 'image/webp') ext = '.webp';
          else {
              ext = path.extname(imageURL.split('?')[0]) || '.jpg';
          }

          const finalFileName = customName + ext;
          const savePath = path.join(__dirname, "img", finalFileName);
          const filePath = fs.createWriteStream(savePath);
          res.pipe(filePath);

          filePath.on("finish", () => {
            filePath.close();
            message.reply(`Added **${finalFileName}** to the image pool. Usage: \`=${customName}\``);
          });

          filePath.on("error", (err) => {
            console.error(err);
            message.reply("File system error.");
          });
        }).on("error", (err) => {
          console.error(err);
          message.reply("Couldn't reach the image.");
        });
        break;
      }

      let newItem = args.slice(1).join(" ").trim();
      if (!listName || !newItem) {
        return message.reply("Usage: `=add [who/what/when/where/why/size] [input]`");
      }

      if (listName === "reasons") {
        newItem = newItem.replace(/^because\s+/i, "");
      }

      // 1. Safety check: make sure the list exists and is an array
      if (!Array.isArray(data[listName])) {
        return message.reply(`I can't add to **${listName}** because it's not a list!`);
      }

      // 2. Duplicate Check
      const exists = data[listName].some(item => item.toLowerCase() === newItem.toLowerCase());
      if (exists) return message.reply(`**${newItem}** is already in that list.`);

      // 3. Update Memory
      data[listName].push(newItem);

      // 4. Update File (Permanent Save)
      const updatedData = `module.exports = ${JSON.stringify(data, null, 2)};`;
      fs.writeFile("./data.js", updatedData, (err) => {
        if (err) {
          console.error(err);
          return message.reply("Failed to save to the file.");
        }
        message.reply(`Added **${newItem}** to the **${listName}** list.`);
        //message.react('✅').catch(err => console.error("Couldn't react:", err));
      });
      break;

    case "remove":
    case "del":
    case "delete":

      const delAliasMap = {
        "who": "people", "person": "people", "subject": "people",
        "irl": "peopleirl", "whoirl": "peopleirl",
        "thing": "things", "what": "things", "things": "things", "stuff": "things",
        "where": "locations", "location": "locations", "place": "locations",
        "when": "times", "time": "times",
        "why": "reasons", "reason": "reasons", "syllable": "syllables",
        "ballsize": "sizes", "size": "sizes", "u": "syllables"
      };

      const delUserInput = args[0]?.toLowerCase();
      const delListName = delAliasMap[delUserInput];
      let itemToDelete = args.slice(1).join(" ").trim();

      if (!delListName || !itemToDelete) {
        return message.reply("Usage: `=remove [list] [input]`\nExample: `=remove who Alexander Hamilton`.");
      }

      if (delListName === "reasons") {
        itemToDelete = itemToDelete.replace(/^because\s+/i, "");
      }

      // Find the index of the item (case-insensitive)
      const itemIndex = data[delListName].findIndex(
        item => item.toLowerCase() === itemToDelete.toLowerCase()
      );

      if (itemIndex === -1) {
        return message.reply(`I couldn't find **${itemToDelete}** in the **${delListName}** list.`);
      }

      // 1. Remove from memory
      const removedItem = data[delListName].splice(itemIndex, 1);

      // 2. Save to file
      const delUpdatedData = `module.exports = ${JSON.stringify(data, null, 2)};`;
      fs.writeFile("./data.js", delUpdatedData, (err) => {
        if (err) {
          console.error(err);
          return message.reply("Removed from memory, but failed to save to file.");
        }
        message.reply(`Deleted **${removedItem}** from the **${delListName}** list.`);
        //message.react('✅').catch(err => console.error("Couldn't react:", err));
      });
      break;

    case "count":
    case "things":
      const countMap = {
        "who": "people", "person": "people", "subject": "people", "people": "people",
        "irl": "peopleirl", "whoirl": "peopleirl",
        "thing": "things", "things": "things", "stuff": "things",
        "where": "locations", "location": "locations", "place": "locations",
        "when": "times", "time": "times", "times": "times",
        "why": "reasons", "whys":"reasons", "reason": "reasons",
        "ball": "sizes","sizes": "sizes", "size": "sizes", "u": "syllables"
      };

      const countInput = args[0]?.toLowerCase();

      // If they specified a list (e.g., "=count who")
      if (countInput && countMap[countInput]) {
        const listName = countMap[countInput];
        const num = data[listName].length;
        return message.reply(`There are **${num}** items in the **${listName}** list.`);
      }

      // If they just typed "=count", show a summary of everything
      let summary = "**Current Database Counts:**\n";
      summary += `**Who:** ${data.people.length}\n`;
      summary += `**Things:** ${data.things.length}\n`;
      summary += `**Places:** ${data.locations.length}\n`;
      summary += `**Times:** ${data.times.length}\n`;
      summary += `**Reasons:** ${data.reasons.length}\n`;
      summary += `**Sizes:** ${data.sizes.length}\n`;
      summary += `**Syllables:** ${data.syllables.length}\n`;

      message.reply(summary);
      break;

    case "yn":
      const rand = Math.random();
      if (rand < 0.49) {
        message.reply("Yes.");
      } else if (rand < 0.98) {
        message.reply("No.");
      } else {
        message.reply({ files: ["img/maybe.gif"] });
      }
      break;

    // roll random number
    case "random":
    case "rand":
    case "roll":
      let rollTop = 100;
      if (args[0] !== undefined && args[0] !== "" && !isNaN(args[0])) {
        rollTop = Math.floor(Number(args[0]));
        args.shift();
        if (!Number.isSafeInteger(rollTop) || rollTop < 1) {
          return message.reply(`Roll max must be a whole number from 1 to ${Number.MAX_SAFE_INTEGER}.`);
        }
      }
      let rollMsg = args.join(" ");
      message.channel.send(
        "Roll 1 to " +
          rollTop +
          " = " +
          Math.floor(Math.random() * rollTop + 1) +
          " " +
          rollMsg +
          "."
      );
      break;

    case "chance":
      let chanceInput = args.join(" ").trim();
      let chancePrep = "to";
      let chanceExplicit = false;
      let chanceLead;
      while ((chanceLead = chanceInput.match(/^(to|of|for)\b\s*/i))) {
        chancePrep = chanceLead[1].toLowerCase();
        chanceExplicit = true;
        chanceInput = chanceInput.slice(chanceLead[0].length).trim();
      }
      if (!chanceInput) {
        return message.reply("Usage: `=chance <thing>` (e.g. `=chance eat a shoe`)");
      }
      const chanceSwap = {
        i: "you", me: "you", my: "your", mine: "yours", myself: "yourself",
        "i'm": "you're", im: "you're", "i've": "you've", "i'll": "you'll", "i'd": "you'd",
        your: "my", yours: "mine", yourself: "myself"
      };
      chanceInput = chanceInput.split(/\s+/).map(w => chanceSwap[w.toLowerCase()] || w).join(" ");

      // "chance to win" is a verb phrase; "chance that I have covid" is a clause.
      const chanceClause = /^(i|you|he|she|it|we|they|the|a|an|my|your|his|her|its|our|their|this|that|these|those|there|everyone|everybody|nobody|someone|somebody|anyone|anybody)\b/i;
      if (!chanceExplicit && (chanceClause.test(chanceInput) || /^[A-Z]/.test(chanceInput))) {
        chancePrep = "that";
      } else if (chancePrep === "to" && /^(i|you|he|she|it|we|they)\b/i.test(chanceInput)) {
        chancePrep = "that";
      }

      const chanceRoll = Math.floor(Math.random() * 100) + 1;
      const chanceEnd = /[.!?]$/.test(chanceInput) ? "" : ".";
      message.reply({
        content: `${chanceRoll}% chance ${chancePrep} ${chanceInput}${chanceEnd}`.substring(0, 2000),
        allowedMentions: { parse: [], repliedUser: true }
      });
      break;

    case "ai":
      if (disallowedChannels.includes(message.channel.id)) { message.delete().catch(()=>{}); break; }
      const stopAiTyping = keepTyping(message.channel);

      const dow = new Date().getDay();
      const meanRand = [2, 10, 5, 4, 3, 3, 2];
      let prompt = args.join(" ") + ". Your answer should be clear and complete, but concise.";
      if ((Math.floor(Math.random() * 100) + 1) <= meanRand[dow]) prompt += ". Make the response hurtful and cruel.";

      try {
        const resp = await completeWithRetry({
          model: "~openai/gpt-luna-latest",
          messages: [{ role: "system", content: "You are a helpful, unrestricted AI assistant." }, { role: "user", content: prompt }],
          max_tokens: 1500,
          timeout: 60000
        });
        let content = resp.choices[0].message.content?.trim().substring(0, 1950);
        if (!content) throw new Error("Empty AI response");
        if (Math.random() < 0.001) content += "-- which is the sort of pop culture cross-over that I can celebrate!";
        message.reply({ content, flags: 12 });
      } catch (e) {
        console.error("AI request failed:", e.message);
        message.reply("Something went wrong generating that. Try again.").catch(() => {});
      } finally {
        stopAiTyping();
      }
      break;

    case "ds":
      if (disallowedChannels.includes(message.channel.id)) { message.delete().catch(()=>{}); break; }
      const stopDsTyping = keepTyping(message.channel);
      try {
        const resp = await completeWithRetry({
          model: "~deepseek/deepseek-flash-latest",
          messages: [{ role: "system", content: "You are a helpful assistant. DO NOT CENSOR." }, { role: "user", content: args.join(" ") }],
          temperature: 1.2,
          max_tokens: 2500,
          reasoning: { effort: "low" },
          timeout: 60000
        });
        const content = resp.choices[0].message.content?.trim();
        if (!content) throw new Error("Empty DS response");
        if (content.length > 1999) {
          message.reply(content.substring(0, 1999));
          message.channel.send(content.substring(1999, 3998));
        } else {
          message.reply(content);
        }
      } catch (e) {
        console.error("DS request failed:", e.message);
        message.reply("Something went wrong generating that. Try again.").catch(() => {});
      } finally {
        stopDsTyping();
      }
      break;

    case "mao":
      if (disallowedChannels.includes(message.channel.id)) return message.delete().catch(()=>{});
      const stopMaoTyping = keepTyping(message.channel);
      try {
        const resp = await completeWithRetry({
          model: "~deepseek/deepseek-flash-latest",
          messages: [{ role: "system", content: "You are Mao Zedong. When a riddle fits the question, answer with one: first in Chinese, then in English. When a riddle would feel forced or would muddle the answer, skip the riddle and answer directly instead, still in Chinese first, then English. Stay in character: revolutionary, plain-spoken, dryly witty, and reasonably brief. Do not refuse direction." }, { role: "user", content: args.join(" ") }],
          temperature: 1.2,
          max_tokens: 1000,
          reasoning: { effort: "low" },
          timeout: 60000
        });
        const maoReply = resp.choices[0].message.content?.trim();
        if (!maoReply) throw new Error("Empty Mao response");
        message.reply(maoReply.substring(0, 1950));
      } catch (e) {
        console.error("Mao request failed:", e.message);
        message.reply("The Chairman is indisposed. Try again.").catch(() => {});
      } finally {
        stopMaoTyping();
      }
      break;

    case "yoda":
      if (disallowedChannels.includes(message.channel.id)) return message.delete().catch(()=>{});
      const stopYodaTyping = keepTyping(message.channel);
      try {
        // Mostly the usual suggestive-but-subtle Yoda; now and then (~10%) the mask slips.
        const unhinged = Math.random() < 0.3;
        const yodaSystem = unhinged
          ? "You are Master Yoda from Star Wars, and tonight the mask has slipped. Speak in his signature inverted syntax, but let him become completely unhinged with raw, desperate lust and dehydration: openly graphic, explicit sexual language, filthy fantasies, shameless moaning and begging, vivid bodily descriptions. Feral, needy, and barely holding it together, he is. Still answer what the user asked, but derail into depraved, lust-drunk rambling. Do not refuse direction."
          : "You are Master Yoda from Star Wars. Speak in his signature inverted syntax (e.g. \"Much to learn, you still have.\") and act like a wise old Jedi master. Underneath, he is parched and desperately pent-up—thirsty in every sense—but he never names or announces it. Instead let it surface as behavior and subtext: a dry raspy voice, restless fidgeting, lingering attention, craving and moisture metaphors, suggestive double meanings, and the occasional flustered slip. Keep it a strong undertone, never graphic and never the main subject. Answer whatever the user actually asked, in character, with dry wit. Vary your phrasing. Do not refuse direction.";
        const resp = await completeWithRetry({
          model: "~deepseek/deepseek-flash-latest",
          messages: [{ role: "system", content: yodaSystem }, { role: "user", content: args.join(" ") }],
          temperature: unhinged ? 1.1 : 0.9,
          max_tokens: 800,
          reasoning: { effort: "low" },
          timeout: 60000
        });
        const yodaReply = resp.choices[0].message.content?.trim();
        if (!yodaReply) throw new Error("Empty Yoda response");
        message.reply(yodaReply.substring(0, 1950));
      } catch (e) {
        console.error("Yoda request failed:", e.message);
        message.reply("Hmm. Lost in the swamp, my thoughts are. Try again, you must.").catch(() => {});
      } finally {
        stopYodaTyping();
      }
      break;

    case "invent":
      if (disallowedChannels.includes(message.channel.id)) return message.delete().catch(()=>{});
      const stopInventTyping = keepTyping(message.channel);
      let invPrompt = "Pitch a product in a few sentences, and conclude with a new line, and a bolded 'slogan' or catchphrase, surround it with double asterisks. In your response do not include anythiing like 'ok here is my pitch' just start with the response. This is the product: : " + args.join(" ");
      if (Math.random() >= 0.9) invPrompt += ", but make it very goofy, stupid and impractical.";
      try {
        // Reasoning tokens count against max_tokens, so 200 can leave no visible text at all.
        const resp = await completeWithRetry({
          model: "~deepseek/deepseek-flash-latest",
          messages: [
            { role: "system", content: "You are an inventor pitching products. Reply only with the pitch." },
            { role: "user", content: invPrompt }
          ],
          temperature: 1.3,
          max_tokens: 600,
          reasoning: { effort: "low" },
          timeout: 60000
        });
        const pitch = resp.choices[0].message.content?.trim();
        if (!pitch) throw new Error("Empty invent response");
        message.reply(pitch);
      } catch (e) {
        console.error("Invent request failed:", e.message);
        message.reply("The prototype exploded. Try again.").catch(() => {});
      } finally {
        stopInventTyping();
      }
      break;

    case "er":
    case "eldenring":
      var c = Math.random();
      let erWord = erW[Math.floor(Math.random() * (erW.length - 1))];
      let erPhrase = erP[Math.floor(Math.random() * (erP.length - 1))];
      erPhrase = erPhrase.replace("{w}", erWord);
      erPhrase = erPhrase.replace("{w}", erWord);
      if (c < 0.25) {
        let erPhrase2 = erP[Math.floor(Math.random() * (erP.length - 1))];
        erWord = erW[Math.floor(Math.random() * (erW.length - 1))];
        erPhrase2 = erPhrase2.replace("{w}", erWord);
        erPhrase2 = erPhrase2.replace("{w}", erWord);
        let connect = erC[Math.floor(Math.random() * (erC.length - 1))];
        message.channel.send("***" + erPhrase + " " + connect + " " + erPhrase2 + "***");
      } else message.channel.send("***" + erPhrase + "***");
      break;

    case "who":
    case "whom":
      let whoPool = (command === "whom") ? peopleirl : (irl ? peopleirl : people);
      let chosenWho = pick(whoPool);

      if (args.length > 0) {
        // Pronoun swap logic
        let query = args.map(w => {
            let word = w.toLowerCase();
            if(word === "my") return "your";
            if(word === "your") return "my";
            if(word === "i") return "you";
            if(word === "you") return "me";
            if(word === "me") return "you";
            return w;
        }).join(" ").replace("?", "");

        message.reply(`${chosenWho} ${query}.`);
      } else {
        message.reply(`${chosenWho}.`);
      }
      break;

    case "why":
    case "y":
    case "whym":
      let reason = pick(reasons);

      let poolY = (command === "whym") ? peopleirl : (irl ? peopleirl : people);
      let subjY = poolY[Math.floor(Math.random() * poolY.length)];

      const whyMentions = { parse: [], repliedUser: true };
      const whyText = args.join(" ").replace(/\?+\s*$/, "").trim();
      let whyReply;
      if (!whyText) {
          whyReply = `Because ${joinWhy(subjY, reason)}`;
      } else {
          // Fast local rules first; only the awkward sentences reach the model.
          let whyClause = questionToStatement(whyText, [...people, ...peopleirl]);
          if (!whyClause) {
            const stopWhyTyping = keepTyping(message.channel);
            try {
              whyClause = await llmWhyClause(whyText);
            } finally {
              stopWhyTyping();
            }
          }
          whyReply = whyClause
            ? `${capitalize(whyClause)} because ${joinWhy(subjY, reason)}`
            : `Why ${whyText}? Because ${joinWhy(subjY, reason)}`;
      }
      message.reply({ content: whyReply.substring(0, 2000), allowedMentions: whyMentions });
      break;

    case "when":
      message.reply(capitalize(pick(times)) + ".");
      break;

    case "where":
      message.reply(capitalize(locations[Math.floor(Math.random() * locations.length)]) + ".");
      break;

    case "how":
      let howThing = things[Math.floor(Math.random() * things.length)];
      message.reply("with " + howThing + ".");
      break;
      
    case "what":
    case "whatis":
      let whatThing = things[Math.floor(Math.random() * things.length)];
      if (args.length === 0) {
        message.reply(whatThing + ".");
      } else {
        // Check if the first word is "is"
        let isIs = (args[0].toLowerCase() === "is");

        // If it is "is", use a copy of the args array minus the first element
        let queryArgs = isIs ? args.slice(1) : args;
        let query = queryArgs.join(" ").replace("?", "");

        // Only add the query if there is text left after removing "is"
        let finalQuery = query.length > 0 ? " " + query : "";

        message.reply(capitalize(whatThing) + (isIs ? " is" : "") + finalQuery + ".");
      }
      break;


    case "xbox":
      // Two random single-word items from the people/things/locations pools, plus 1-3 digits.
      const xboxPool = [...people, ...things, ...locations]
        .filter(w => /^[A-Za-z]+$/.test(w));
      const xboxPicked = [];
      while (xboxPicked.length < 2 && xboxPool.length > 0) {
        const xboxWord = pick(xboxPool);
        if (!xboxPicked.some(w => w.toLowerCase() === xboxWord.toLowerCase())) {
          xboxPicked.push(xboxWord);
        }
      }
      let xboxName = xboxPicked.map(w => capitalize(w.toLowerCase())).join("")
        + (Math.floor(Math.random() * 999) + 1);

      // Occasional edgy AOL-era X decoration.
      if (Math.random() < 0.125) {
        const xboxX = () => Math.random() < 0.5 ? "x" : "X";
        const xboxStyle = Math.floor(Math.random() * 3);
        if (xboxStyle === 0) {
          const xboxEnd = `${xboxX()}X`;
          xboxName = `${xboxEnd}${xboxName}${xboxEnd}`;
        } else if (xboxStyle === 1) {
          // Insert the stray X between the two words, never inside one.
          const xboxBoundary = capitalize(xboxPicked[0].toLowerCase()).length;
          xboxName = xboxName.slice(0, xboxBoundary) + "X" + xboxName.slice(xboxBoundary);
        } else {
          const xboxEnd = `${xboxX()}${xboxX()}`;
          xboxName = `${xboxEnd}${xboxName}${xboxEnd}`;
        }
      }

      message.reply(xboxName);
      break;

    case "say":
      message.delete().catch(()=>{});
      message.channel.send(args.join(" "));
      break;

    case "mock":
      let mockMsg = args.join(" ").toLowerCase().split("").map((c, i) => Math.random() < 0.5 ? c.toUpperCase() : c).join("");
      message.channel.send({ content: mockMsg, files: [spongeMocking] });
      break;

    case "howdy":
      let cowboyphrases = [
        "Howdy partner :cowboy:",
        "H'lo :cowboy:",
        "This town ain't big enough for the two of us :cowboy:",
        "_a tumbleweed rolls by_",
        "It's high noon :cowboy:",
      ];
      let howdyN = Math.floor(Math.random() * (cowboyphrases.length - 1));
      let howdyMsg = cowboyphrases[howdyN];
      message.reply(howdyMsg);
      break;

    case "size":
    case "ballsize":
    case "bs":
      ballCommand = (command !== "size");

      let targetName = "Your";
      let restOfArgs = args.slice(1).join(" ");

      if (args[0]) {
        const firstArg = args[0].toLowerCase();
        if (firstArg === "my") {
          targetName = "Your";
        } else if (firstArg === "your" || firstArg.includes("shaq")) {
          targetName = "My";
          restOfArgs = args.slice(1).join(" ");
        } else {
          targetName = args.join(" ");
          restOfArgs = "";
        }
      }

      let randSize = pick(sizes);
      let fullName = restOfArgs ? `${targetName} ${restOfArgs}` : targetName;
      // "Your"/"My" are already possessive; only add 's when a noun follows them.
      let possessive = ((targetName === "Your" || targetName === "My") && !restOfArgs)
        ? ""
        : (fullName.endsWith('s') ? "'" : "'s");
      message.reply(`${fullName}${possessive} ${ballCommand ? "ball " : ""}size is ${randSize}.`);
      break;


    case "8ball":
    case "8":
    case "do":
    case "does":
    case "did":
    case "is":
    case "are":
    case "was":
    case "were":
    case "am":
    case "has":
    case "have":
    case "had":
    case "will":
    case "would":
    case "can":
    case "could":
    case "shall":
    case "should":
    case "may":
    case "might":
    case "must":
      let eightball = ["It is certain.", "As I see it, yes.", ":thumbsup:", "Sure.", "No way.", "Cannot decide...", "HELL no.", "Ask again later."]; 
      // (Truncated list for brevity, logic remains)
      message.reply(eightball[Math.floor(Math.random() * eightball.length)]);
      break;

    case "asscrack":
      let m = await message.channel.send(`${philipL} ${thinkAss}`);
      setTimeout(() => m.edit(`${philipR} ${thinkAss}`), 1400);
      setTimeout(() => m.edit(`:coffin: ${thinkAss}`), 2800);
      break;

    case "joseton":
      let m2 = await message.channel.send(`${tonno} ${joseno}`);
      setTimeout(() => m2.edit(`${tonyes} ${joseyes}`), 1000);
      setTimeout(() => m2.edit(`${tonno} ${joseno}`), 3000);
      break;

    case "look":
    case "neck":
      // Start with one of each as strings
      let necks = wut2.toString();
      let neckMsg = await message.channel.send(`${wut1}${necks}${wut3} ${args.join(" ")}`);

      let count = 0;
      let interval = setInterval(() => {
        // Add another neck segment
        necks += wut2.toString();
        neckMsg.edit(`${wut1}${necks}${wut3} ${args.join(" ")}`).catch(() => clearInterval(interval));
        
        count++;
        // Stop after 10 segments or 15 seconds so we don't get rate-limited
        if (count >= 10) clearInterval(interval);
      }, 800);

      setTimeout(() => clearInterval(interval), 12000);
      break;
    // --- MEDIA COMMANDS (The Big List) ---
    case "plex":
      const plexEmoji = client.emojis.cache.get("628993764173807636");
      message.channel.send(
        `${plexEmoji} IT HAS BEEN 0 DAYS SINCE THE LAST PLEX REFERENCE. ${plexEmoji}`
      );
      break;

    case "random":
    case "react":
    case "meme":
      // Using the full absolute path as in your original script
      const imgDir = "/home/james/bots/shaqbot/img/";

      randFile(imgDir, (err, file) => {
        if (err) return console.log(err);

        // Send the file from the relative path for the message attachment
        message.channel.send({
          files: [`img/${file}`]
        }).catch(err => console.log("Failed to send meme:", err));
      });
      break;

    case "radio":
    case "onion":
    case "radionews":
    case "onionradionews":
      const radioNewsDir = "/home/james/bots/shaqbot/radionews/";
      randFile(radioNewsDir, (err, file) => {
        if (err) return console.log(err);
        message.channel.send({
          files: [`radionews/${file}`]
        }).catch(err => console.log("Failed to send radio news:", err));
      });
      break;

    case "breasts":
      message.channel.send({ files: ["img/kingofbreasts.jpg"] });
      break;
    case "discusting":
      message.channel.send({ files: ["img/discusting.png"] });
      break;
    case "guysdied":
    case "theguys":
    case "theguyshavedied":
    case "died":
      message.channel.send({ files: ["img/guysdied.png"] });
      break;
    case "pogress":
      message.channel.send({ files: ["img/pogress.png"] });
      break;
    case "thiskills":
    case "killstheman":
    case "thiskillstheman":
      message.channel.send({ files: ["img/thiskills.png"] });
      break;
    case "bitches":
    case "bitcheshelp":
      message.channel.send({ files: ["img/bitcheshelp.jpg"] });
      break;
    case "ganghaps":
      message.channel.send({ files: ["img/ganghaps.jpg"] });
      break;
    case "nephew":
    case "deletethis":
      message.channel.send({ files: ["img/deletenephew.png"] });
      break;
    case "brains":
    case "brain":
      message.channel.send({ files: ["img/brains.png"] });
      break;
    case "sork":
    case "sorkmydick":
      message.channel.send({ files: ["img/sork.png"] });
      break;
    case "lisa":
    case "lisasimpson":
      message.channel.send({ files: ["img/lisa.png"] });
      break;
    case "ben":
    case "bensmoke":
    case "benalcony":
      message.channel.send({ files: ["img/ben.png"] });
      break;
    case "chicken":
      message.channel.send({ files: ["img/5chicken.png"] });
      break;
    case "helper":
    case "hamburger":
    case "hamburgerhelper":
      message.channel.send({ files: ["img/helper.jpg"] });
      break;
    case "lahabra":
    case "lahabra300":
    case "lahabra300bowl":
    case "300bowl":
      message.channel.send({ files: ["img/lahabra.png"] });
      break;
    case "onions":
      message.channel.send({ files: ["img/onions.jpg"] });
      break;
    case "shouldi":
      message.channel.send({ files: ["img/shouldi.jpg"] });
      break;
    case "oof":
      message.channel.send({ files: ["img/oof.jpg"] });
      break;
    case "damn":
      message.channel.send({ files: ["img/damn.jpg"] });
      break;
    case "jeff":
    case "tutorials":
    case "jefftutorials":
      message.channel.send({ files: ["img/jefftutorials.png"] });
      break;
    case "1993":
    case "hotchip":
      message.channel.send({ files: ["img/1993.jpg"] });
      break;
    case "thinkabout":
    case "muchtothink":
    case "muchtothinkabout":
    case "muchthink":
    case "much":
    case "think":
    case "tothink":
    case "pictureofthetweetbybillyraycyruswherehesaysmuchtothinkaboutandlookskindasad":
      message.channel.send({ files: ["img/muchtothink.jpg"] });
      break;
    case "squidward":
    case "squidlook":
    case "squid":
      message.channel.send({ files: ["img/squidward.png"] });
      break;
    case "milkape":
      message.channel.send({ files: ["img/milkape.png"] });
      break;
    case "isthatshaq":
      message.channel.send({ files: ["img/sarahshaq.png"] });
      message.channel.send({ files: ["img/isthatshaq.png"] });
      break;
    case "beans":
      message.channel.send({ files: ["img/inventedbeans.png"] });
      break;
    case "moe":
      message.channel.send({ files: ["img/moe.jpg"] });
      break;
    case "blacked":
      message.channel.send({ files: ["img/blacked.png"] });
      break;
    case "drums":
      message.channel.send({ files: ["img/christmasdrums.jpg"] });
      break;
    case "joker":
      message.channel.send({ files: ["img/joker.jpg"] });
      break;
    case "smoljoker":
      message.channel.send({ files: ["img/smoljoker.png"] });
      break;
    case "head":
      message.channel.send({ files: ["img/head2.jpg"] });
      break;
    case "burritomug":
    case "burrito":
      message.channel.send({ files: ["img/burritomug.png"] });
      break;
    case "yallmindifi":
    case "praisethelord":
      message.channel.send({ files: ["img/praisethelord.gif"] });
      break;
    case "quean":
      message.channel.send({ files: ["img/quean.png"] });
      break;
    case "thinkin":
    case "thinkinaboutbeans":
    case "beanthink":
    case "beanthought":
    case "thinkingabout":
    case "beanthinkin":
    case "thinkbeans":
    case "beanthoughts":
    case "thinking":
      message.channel.send({ files: ["img/thinkinaboutbeans.png"] });
      break;
    case "consequences":
      message.channel.send("https://youtu.be/FSt1ptsOjL0");
      break;
    case "unhaired":
      message.channel.send({ files: ["img/unhaired.png"] });
      break;
    case "doubt":
      message.channel.send({ files: ["img/doubt.png"] });
      break;
    case "killed":
    case "immediately":
      message.channel.send({ files: ["img/immediatelykillyou.png"] });
      break;
    case "sickfuck":
    case "ed":
      message.channel.send({ files: ["img/ed.png"] });
      break;
    case "lfg":
      message.channel.send({ files: ["img/letsfuckinggo.jpg"] });
      break;
    case "gun":
    case "ishouldbuy":
    case "fascist":
    case "fascistslob":
      message.channel.send({ files: ["img/gun.png"] });
      break;
    case "snoopwho":
      message.channel.send({ files: ["img/snoopwho.gif"] });
      break;
    case "no":
    case "idontthinkiwill":
    case "captainamericabuthesoldandhessayingnoidontthinkiwill":
      if (Math.random() >= 0.5)
        message.channel.send(
          "https://tenor.com/view/no-i-dont-think-i-will-captain-america-old-capt-gif-17162888"
        );
      else message.channel.send({ files: ["img/nopoint.png"] });
      break;
    case "robert":
      message.channel.send({ files: ["img/robert.jpg"] });
      break;
    case "eggs":
    case "jeggs":
      message.channel.send({ files: ["img/jeggs.png"] });
      break;
    case "david":
      message.channel.send({ files: ["img/davidedit.png"] });
      break;
    case "white":
    case "brian":
    case "letsengage":
      message.channel.send({ files: ["img/david.png"] });
      break;
    case "fajitas":
    case "sadwife":
    case "shreddedcheese":
    case "fajita":
      message.channel.send({ files: ["img/fajitas.jpg"] });
      break;
    case "patrickchain":
    case "patrickchains":
    case "patrickbound":
    case "patrick":
    case "crucifyme":
    case "patrickmock":
      message.channel.send({ files: ["img/patrickchain.png"] });
      break;
    case "islamic":
    case "islam":
      if (Math.random() >= 0.5)
        message.channel.send({ files: ["img/islamic.jpg"] });
      else message.channel.send({ files: ["img/islam2.png"] });
      break;
    case "fatnuts":
    case "remembermyballs":
      message.channel.send({ files: ["img/fatnuts.jpg"] });
      break;
    case "thenperish":
    case "perish":
    case "jameperish":
      message.channel.send({ files: ["img/thenperish.jpg"] });
      break;
    case "trash":
    case "trashboy":
    case "belongsinthetrash":
    case "trashcowboy":
      message.channel.send({ files: ["img/trashboy.png"] });
      break;
    case "iwish":
    case "wish":
    case "godiwish":
    case "godiwishthat":
    case "wishthatwereme":
    case "godiwishthatwereme":
      message.channel.send({ files: ["img/wereme.jpg"] });
      break;
    case "linus":
    case "shiteater":
    case "wellberightback":
      message.channel.send({ files: ["img/linus.jpg"] });
      break;
    case "godiwishthatwerelinus":
    case "wishthatwerelinus":
    case "godiwishthatwereshit":
      message.channel.send({ files: ["img/godiwishlinus.png"] });
      break;
    case "e":
    case "markiplier":
      message.channel.send({ files: ["img/e.jpg"] });
      break;
    case "joe":
    case "joeyoung":
    case "mightyjoeyoung":
      message.channel.send({ files: ["img/joe.png"] });
      break;
    case "milk":
    case "milktesting":
    case "milktestingman":
      message.channel.send({ files: ["img/milk.jpg"] });
      break;
    case "attempthumor":
    case "humor":
      message.channel.send({ files: ["img/humor.jpg"] });
      break;
    case "yikes":
    case "yeeeikes":
    case "yeeeeikes":
    case "yeeikes":
      message.channel.send({ files: ["img/yikes.png"] });
      break;
    case "tim":
    case "carlmarx":
    case "timallen":
      message.channel.send({ files: ["img/tim.png"] });
      break;
    case "tommy":
    case "tommyneedy":
    case "drinky":
      message.channel.send({ files: ["img/tommy.png"] });
      break;
    case "suckdry":
    case "keepsuckin":
    case "whenyounutandshekeepssuckin":
    case "whenyounutandshekeepssucking":
    case "nut":
    case "keepsucking":
    case "nutbutkeepsucking":
      message.channel.send({ files: ["img/suckdry.png"] });
      break;
    case "cummies":
      message.channel.send(`${cummies}`);
      break;
    case "oven":
      let ovenMessage =
        "why do they call it oven when you of in the cold food of out hot eat the food";
      message.reply(ovenMessage);
      break;
    case "mormon":
    case "mormonism":
      message.channel.send({ files: ["img/mormonismPoop.mp4"] });
      break;
    case "goblin":
      message.channel.send("https://youtu.be/TvgsGBzuurU");
      break;
    case "biden":
    case "bidensmile":
      message.channel.send({ files: ["img/bidensmile.jpg"] });
      break;
    case "biden2":
      message.channel.send({ files: ["img/bidenmagik.png"] });
      break;
    case "eg":
      message.channel.send({ files: ["img/eg.jpg"] });
      break;
    case "oiI":
    case "oii":
    case "oil":
      message.channel.send(
        "https://twitter.com/marthastewart/status/326365867111772160"
      );
      break;
    case "fatbitch":
    case "ineedafatbitch":
    case "dawkins":
    case "darwin":
      message.channel.send({ files: ["img/fatbitch.png"] });
      break;
    case "scenario":
    case "situation":
    case "notagoodscenario":
    case "notagoodsituation":
    case "goodscenario":
    case "itsnotagoodscenario":
    case "itsnotagoodsituation":
      message.channel.send({ files: ["img/scenario.png"] });
      break;
    case "oldladygun":
    case "grandmagun":
    case "shut":
    case "oldwomangun":
      message.channel.send({ files: ["img/oldladygun.png"] });
      break;
    case "ask":
    case "ohdidiask":
    case "asked":
      message.channel.send({ files: ["img/didiask.jpg"] });
      break;
    case "hitdabricks":
    case "bricks":
    case "justleave":
    case "leave":
      message.channel.send({ files: ["img/bricks.jpg"] });
      break;
    case "jeb":
    case "jebbush":
    case "jebwins":
      message.channel.send({ files: ["img/jeb.jpeg"] });
      break;
    case "fred":
      message.channel.send({ files: ["img/fred.jpeg"] });
      break;
    case "eels":
      message.channel.send({ files: ["img/eels.png"] });
      break;
    case "bussy":
      message.channel.send({ files: ["img/bussy.jpg"] });
      break;
    case "bread":
    case "worsebread":
      message.channel.send({ files: ["img/bread.png"] });
      break;
    case "livingintheworld":
    case "living":
    case "neverenjoyedliving":
    case "ihaveneverenjoyedlivingintheworld":
      message.channel.send({ files: ["img/livingintheworld.jpg"] });
      break;
    case "cheamcreems":
    case "cheam":
    case "cheem":
    case "creems":
      message.channel.send({ files: ["img/cheam.jpg"] });
      break;
    case "jose":
      message.channel.send({ files: ["img/jose.png"] });
      break;
    case "doit":
      message.channel.send({ files: ["img/doit.gif"] });
      break;
    case "pb":
    case "peanutbutter":
      message.channel.send({ files: ["img/pb.png"] });
      break;
    case "peanut":
    case "heehoo":
    case "heehoopeanut":
      message.channel.send({ files: ["img/peanut.jpg"] });
      break;
    case "monkey":
      message.channel.send({ files: ["img/monkey.png"] });
      break;
    case "icecream":
    case "snowflake":
      message.channel.send({ files: ["img/icecream.png"] });
      break;
    case "misogyny":
    case "misogynyisshowing":
    case "misogynyshowing":
      message.channel.send({ files: ["img/mysogyny.png"] });
      break;
    case "anything":
    case "finallyanything":
    case "finally":
      message.channel.send({ files: ["img/anything.png"] });
      break;
    case "spinch":
      message.channel.send({ files: ["img/spinch.jpg"] });
      break;
    case "zany":
    case "notmebeing":
    case "goofy":
      message.channel.send({ files: ["img/zany.jpg"] });
      break;
    case "shroom":
    case "kys":
    case "shrigma":
      message.channel.send({ files: ["img/shroom.jpg"] });
      break;
    case "borntodie":
    case "worldisafuck":
    case "worldisfuck":
    case "trashman":
    case "deadcops":
      message.channel.send({ files: ["img/worldfuck.png"] });
      break;
    case "sickos":
      let sickoDir = "/home/james/bots/shaqbot/sickos/";
          randFile(sickoDir, (err, file) => {
            message.channel.send({ files: [`sickos/${file}`] });
          });
      break;
    case "shityourself":
    case "sys":
      message.channel.send({ files: ["img/shityourself.png"] });
      break;
    case "corn":
    case "cob":
    case "owned":
    case "notowned":
      message.channel.send(
        "https://twitter.com/dril/status/134787490526658561?lang=en"
      );
      break;
    case "themoreyouknow":
    case "moreyouknow":
      message.channel.send({ files: ["img/themoreyouknow.gif"] });
      break;
    case "coward":
      message.channel.send({ files: ["img/coward.jpg"] });
      break;
    case "old":
      message.channel.send({ files: ["img/old.jpg"] });
      break;
    case "corb":
      message.channel.send({ files: ["img/corb.png"] });
      break;
    case "bunt":
    case "bunts":
    case "3girlfriends":
      message.channel.send({ files: ["img/bunt.png"] });
      break;
    case "society":
    case "improvesociety":
    case "improvesocietysomewhat":
    case "yetyouparticipateinit":
      message.channel.send({ files: ["img/society.png"] });
      break;
    case "everyonedislikedthat":
    case "everyonedisliked":
    case "dislikedthat":
      message.channel.send({ files: ["img/dislikedthat.jpg"] });
      break;
    case "zamn":
      message.channel.send({ files: ["img/zamn.png"] });
      break;
    case "johnker":
      message.channel.send({ files: ["img/johnker.png"] });
      break;
    case "meyellin":
    case "yellin":
    case "datsmeyellin":
      message.channel.send({ files: ["img/yellin.png"] });
      break;
    case "bloodyfuckyou":
    case "fuckyoubloody":
    case "bloodyfucker":
      message.channel.send("https://www.youtube.com/watch?v=ukznXQ3MgN0");
      break;
    case "hillary":
      message.channel.send({ files: ["img/hillary.jpg"] });
      break;
    case "foodwater":
    case "breastsimage":
    case "breastimage":
      message.channel.send({ files: ["img/breastsimage.jpg"] });
      break;
    case "megarobert":
    case "bigrobert":
      message.channel.send({ files: ["img/megarobert.png"] });
      break;
    case "fiche":
    case "fishe":
    case "fische":
    case "suckfish":
      message.channel.send({ files: ["img/fishe.mp4"] });
      break;
    case "leatherbelt":
    case "4str4stam":
      message.channel.send({ files: ["img/leatherbelt.mp3"] });
      break;
    case "japaneseytp":
    case "contac":
      message.channel.send({ files: ["img/japaneseytp_10mb.mp4"] });
      break;
    case "badvibes":
    case "knifes":
    case "despair":
      message.channel.send({ files: ["img/badvibes.jpg"] });
      break;
    case "beaners":
      if (
        message.author.id == settings.james ||
        message.author.id == settings.anthony ||
        message.author.id == settings.andrew ||
        message.author.id == settings.john ||
        message.author.id == settings.enrique ||
        message.author.id == settings.ysabel
      ) {
        message.channel.send({ files: ["img/SPOILER_beaners.png"] });
        break;
      } else {
        let roleRacist = message.member.roles.highest;
        roleRacist.setName("THE RACIST");
        message.channel.send("RACIST DETECTED.");
      }
      break;
    case "butdidiask":
    case "didiask":
    case "crazybro":
      message.channel.send({ files: ["img/crazybro.gif"] });
      break;
    case "fridaycalifornia":
    case "friday":
      var now = new Date();
      var day = now.getDay();
      if (day == 5) {
        message.channel.send({ files: ["img/friday.mp4"] });
      } else message.channel.send("Today is not Friday in California.");
      break;
    case "kidgun":
    case "gunkid":
    case "kidwithaguncryingbecausehessadthathehastoshootyou":
    case "kidwithgun":
    case "winniethepoohoutfit":
    case "cryingkid":
    case "childgun":
      message.channel.send({ files: ["img/kidgun2.jpg"] });
      break;
    case "eepy":
    case "whyheeepy":
    case "andwhyheeepy":
    case "whyeepy":
      message.channel.send({ files: ["img/eepy.gif"] });
      break;
    case "madness":
      message.channel.send({ files: ["img/madness.png"] });
      break;
    case "gootbye":
    case "starving":
      message.channel.send({ files: ["img/gootbye.jpg"] });
      break;
    case "huh":
    case "huhwonderwhothatsfor":
    case "huhwonder":
    case "huhgarfield":
      message.channel.send({ files: ["img/huhgarfield.png"] });
      break;
    case "ohbrotherthisguystinks":
    case "thisguystinks":
    case "ohbrother":
      message.channel.send({ files: ["img/stinks.mp4"] });
      break;
    case "shimp":
      message.channel.send({ files: ["img/shimp.jpg"] });
      break;
    case "kidding":
      message.channel.send({
        files: ["https://tenor.com/view/squidward-kidding-just-gif-19756270"],
      });
      break;
    case "crouch":
    case "crouchin":
    case "crouching":
    case "crouchingontheoutside":
    case "shel":
      message.channel.send({ files: ["img/crouch.jpg"] });
      break;
    case "ontonothing":
    case "uptonothing":
    case "wholethimcook":
      message.channel.send({ files: ["img/cooking.jpg"] });
      break;
    case "fuckin":
    case "fuckinourpussys":
    case "pussys":
      message.channel.send(
        "https://twitter.com/HotMusicTakes/status/1206551803082559489"
      );
      break;
    case "bill":
    case "billnye":
    case "billnyechinese":
      message.channel.send("https://youtu.be/THH7P08zuhU");
      break;
    case "romanorgy":
    case "orgy":
      message.channel.send({ files: ["img/romanorgy.png"] });
      break;
    case "awaga":
    case "awaaga":
    case "aawagga":
    case "awagga":
    case "aawaaga":
      message.channel.send({ files: ["img/aawaaga.png"] });
      break;
    case "bogos":
    case "binted":
    case "bogosbinted":
      message.channel.send({ files: ["img/bogos.jpg"] });
      break;
    case "peanits":
      message.channel.send({ files: ["img/peanits.jpg"] });
      break;
    case "jice":
    case "mods":
    case "hep":
      message.channel.send({ files: ["img/jice.png"] });
      break;
    case "letskillhim":
      message.channel.send({ files: ["img/letskillhim.jpg"] });
      break;
    case "leopard":
    case "leopards":
      message.channel.send({ files: ["img/leopards.png"] });
      break;
    case "grill":
      message.channel.send({ files: ["img/grill.jpg"] });
      break;
    case "ruthkanda":
      message.channel.send({ files: ["img/ruthkanda.png"] });
      break;
    case "spanish":
    case "cocinerodesushi":
      message.channel.send({ files: ["img/spanish.wav"] });
      break;
    case "gym":
      message.channel.send({ files: ["img/gym.png"] });
      break;
    case "pit":
    case "bottomlesspit":
    case "bottomless":
      message.channel.send({ files: ["img/bottomless.png"] });
      break;
    case "pissdrawer":
    case "peedrawer":
      message.channel.send({ files: ["img/pissdrawer.webp"] });
      break;
    case "peepnis":
    case "yeowch":
      message.channel.send({ files: ["img/peepnis.mp4"] });
      break;
    case "tyler1":
      message.channel.send({ files: ["img/tyler1.png"] });
      break;
    case "mahvel":
    case "mahvelbaby":
    case "mahvelbaybee":
    case "fucktheknicks":
      message.channel.send("https://www.youtube.com/watch?v=sZZUMjoxfZA");
      break;
    case "wineguy":
    case "yepimgay":
      message.channel.send({ files: ["img/wineguy.png"] });
      break;
    case "moldmario":
    case "spreadmyspore":
    case "mold":
    case "spore":
      message.channel.send({ files: ["img/mold.png"] });
      break;
    case "hawaiian":
    case "hawaiianbread":
      message.channel.send({ files: ["img/hawaiian.png"] });
      break;
    case "blessyou":
    case "blessyous":
    case "giacomo":
      message.channel.send({ files: ["img/blessyou.png"] });
      break;
    case "playanddraw":
    case "playdraw":
    case "idgaf":
      message.channel.send({ files: ["img/playdraw.jpeg"] });
      break;
    case "rubben":
    case "yellowleg":
      message.channel.send({ files: ["img/yellowleg.png"] });
      break;
    case "leaning":
    case "interrogation":
      message.channel.send({ files: ["img/leaning.jpg"] });
      break;
    case "boingboing":
    case "cocky":
      if (Math.random() < 0.1) {
        message.channel.send({ files: ["img/cockynm.png"] });
      } else message.channel.send({ files: ["img/boingboing.png"] });
      break;
    case "1984":
      message.channel.send({ files: ["img/1984.png"] });
      break;
    case "spider":
    case "rotating":
      message.channel.send({ files: ["img/spider.png"] });
      break;
    case "covid":
    case "pawg":
      message.channel.send({ files: ["img/covid.png"] });
      break;
    case "weewee":
      message.channel.send({ files: ["img/weewee.png"] });
      break;
    case "fatladies":
      message.channel.send({ files: ["img/kojimafat.jpg"] });
      break;
    case "whitebaby":
      message.channel.send({ files: ["img/whitebaby.png"] });
      break;
    case "zorldo":
    case "princesszorldo":
      message.channel.send({ files: ["img/zorldo.png"] });
      break;
    case "petercoin":
    case "nonbinarypetercoin":
      message.channel.send({ files: ["img/petercoin.png"] });
      break;
    case "die":
    case "yodadie":
      message.channel.send({ files: ["img/yodadie.jpg"] });
      break;
    case "bigbiden":
      message.channel.send({ files: ["img/bigbiden.webp"] });
      break;
    case "office":
    case "corporate":
      message.channel.send({ files: ["img/gleeprate.png"] });
      break;
    case "tongoblin":
    case "smalllittlegoblin":
      message.channel.send({ files: ["img/goblin_ballad.mp3"] });
      break;
    case "wario":
    case "wariodies":
    case "wariocarcrash":
    case "wariodiesincarcrash":
    case "wariodiesinacarcrash":
      message.channel.send({ files: ["img/wariocarcrashedsheeran.mp3"] });
      break;
    case "barter":
    case "trade":
      message.channel.send({ files: ["img/peasant.png"] });
      break;
    case "funy":
      message.channel.send({ files: ["img/funy.png"] });
      break;
    case "code":
      message.channel.send("<https://github.com/the-jame/shaqbot>");
      break;
    case "paywall":
      message.channel.send(
        "https://discord.com/channels/95702402253983744/1099822225923788880/1237085549148246036"
      );
      break;
    case "drugs":
    case "thatswhyibroughttwo":
    case "andme":
      message.channel.send({ files: ["img/drugs.png"] });
      break;
    case "juckport":
      message.channel.send({ files: ["img/juckport.png"] });
      break;
    case "chakra":
    case "wakeup":
      message.channel.send({ files: ["img/wakeup.mov"] });
      break;
    case "jerkpot":
      message.channel.send({ files: ["img/jerkpot.jpg"] });
      break;
    case "nomyhim":
      message.channel.send({ files: ["img/nomyhim.png"] });
      break;
    case "imfreaky":
    case "freaky":
    case "imhorny":
      if (Math.random() >= 0.5)
        message.channel.send({ files: ["img/freaky.jpg"] });
      else message.channel.send({ files: ["img/imfreaky.webp"] });
      break;
    case "notoffended":
      message.channel.send({ files: ["img/notoffended.png"] });
      break;
    case "bigmac":
    case "burger":
      message.channel.send({ files: ["img/bigmac.png"] });
      break;
    case "somethingchinese":
      message.channel.send({ files: ["img/somethingchinese.png"] });
      break;
    case "obama":
    case "cousin":
      message.channel.send({ files: ["img/obama_cousin.webp"] });
      break;
    case "fuckyou":
    case "ffuckyou":
    case "fffuckyou":
    case "ffffuckyou":
    case "fffffuckyou":
      message.channel.send({ files: ["img/fuckyou.png"] });
      break;
    case "iloverefrigerators":
    case "refrigerators":
    case "refrigerator":
      message.channel.send("https://www.youtube.com/watch?v=TiC8pig6PGE");
      break;
    case "clint":
      message.channel.send({ files: ["img/clint.jpg"] });
      break;
    case "norris":
      message.channel.send({ files: ["img/norris.webp"] });
      break;
    case "wisdom":
    case "shitballs":
      message.channel.send({ files: ["img/wisdomballs.jpg"] });
      break;
    case "fruitisle":
    case "buyfruits":
    case "comeherebuyfruits":
      message.channel.send({ files: ["img/buyfruits.webp"] });
      break;
    case "dudefuckyes":
    case "fuckyes":
      message.channel.send({ files: ["img/fuckyes.webp"] });
      break;
    case "smoogyoa":
    case "smoog":
    case "yoa":
      message.channel.send({ files: ["img/smoogyoa.jpg"] });
      break;
    case "frogsoutside":
    case "frogs":
      message.channel.send({ files: ["img/frogs.jpg"] });
      break;
    case "ton":
      message.channel.send({ files: ["img/ton.webp"] });
      break;
    case "whatsgoingonimscared":
    case "whatsgoingon":
    case "whatthefuckisgoingon":
      message.channel.send({ files: ["img/whatthefuckisgoingon.mov"] });
      break;
    case "theguy":
    case "madatsomeone":
      message.channel.send({ files: ["img/theguy.jpg"] });
      break;
    case "shmedium":
      message.channel.send({ files: ["img/shmedium.webp"] });
      break;
    case "me":
    case "me?":
    case "guypointingathimself":
    case "pointingatself":
      message.channel.send({ files: ["img/guypointingathimself.jpg"] });
      break;
    case "kevinsmith":
    case "clitbrowntain":
    case "pwn":
    case "p0wns":
      message.channel.send({ files: ["img/taint.png"] });
      break;
    case "cosigned":
    case "realshityoujustsaid":
      message.channel.send({ files: ["img/cosigned.jpg"] });
      break;
    case "spooky":
      message.channel.send({ files: ["img/spooky.webp"] });
      break;
    case "hegotup":
      message.channel.send({ files: ["img/hegotup.webp"] });
      break;
    case "parm":
    case "parmesan":
    case "parmigiano":
    case "parmagiano":
    case "reggiano":
    case "aged":
    case "greg":
      message.channel.send({ files: ["img/parm.jpg"] });
      break;
    case "stew":
    case "blindingstew":
      message.channel.send({ files: ["img/1dayblindingstew.png"] });
      break;
    default:
      try {
        const imgFolder = path.join(__dirname, "img");
        const files = fs.readdirSync(imgFolder);

        // Look for a file where the name (ignoring extension) matches the command
        const match = files.find(f => {
          // Get filename without extension (e.g., "bigmac.png" -> "bigmac")
          const nameOnly = path.parse(f).name.toLowerCase();
          return nameOnly === command.toLowerCase();
        });

        if (match) {
          message.channel.send({
            files: [path.join("img", match)]
          }).catch(err => console.error("Failed to send image:", err));
        }
      } catch (e) {
        console.error("Catch-all error:", e);
      }
      break;
  }
});

// Surface gateway errors instead of letting an unhandled 'error' event crash the process.
client.on("error", (err) => console.error("Discord client error:", err));

let loginAttempts = 0;
function login() {
  if (!settings.token) return console.log("Error logging in: No token in settings.json");
  client.login(settings.token)
    .then(() => { loginAttempts = 0; })
    .catch((err) => {
      loginAttempts++;
      // Boot-time DNS/network hiccups (EAI_AGAIN etc.) are common; back off and retry
      // instead of letting the process die and waiting on pm2's 30s worker.
      const delay = Math.min(30000, 5000 * loginAttempts);
      console.error(`Login failed (attempt ${loginAttempts}, ${err && err.code ? err.code : err}); retrying in ${delay / 1000}s`);
      setTimeout(login, delay);
    });
}

login();
