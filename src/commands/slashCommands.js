const {
  SlashCommandBuilder,
  REST,
  Routes,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
} = require("discord.js");
const playerManager = require("../services/player");
const settings = require("../services/settings");
const { FISH_VOICE_PREFIX, FISH_VOICE_ID, isFishVoice, getFishAudioKey } = require("../services/fishAudio");
const { sanitizeTextWithDiagnostics } = require("../utils/sanitize");
const { logSanitizerDrop } = require("../utils/sanitizerLog");
const config = require("../../config.json");
const voiceChoices = Object.entries(config.availableVoices).map(
  ([value, item]) => ({ name: item.name, value }),
);

// 1. Define Slash Commands data
const commands = [
  new SlashCommandBuilder()
    .setName("blacklist")
    .setDescription("Управление запретами на озвучку на этом сервере")
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(sub => sub.setName("add").setDescription("Отключить озвучку участника")
      .addUserOption(opt => opt.setName("user").setDescription("Участник").setRequired(true)))
    .addSubcommand(sub => sub.setName("remove").setDescription("Снова разрешить озвучку участника")
      .addUserOption(opt => opt.setName("user").setDescription("Участник").setRequired(true)))
    .addSubcommand(sub => sub.setName("list").setDescription("Показать чёрный список сервера")
      .addIntegerOption(opt => opt.setName("page").setDescription("Страница").setMinValue(1).setMaxValue(1000000))),
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Подключить бота к вашему текущему голосовому каналу"),

  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Отключить бота от голосового канала"),

  new SlashCommandBuilder()
    .setName("say")
    .setDescription("Озвучить текст в голосовом канале")
    .addStringOption((option) =>
      option
        .setName("text")
        .setDescription("Текст для озвучивания")
        .setRequired(true),
    ),

  new SlashCommandBuilder()
    .setName("voice")
    .setDescription("Выбрать ваш личный голос TTS")
    .addStringOption((option) =>
      option
        .setName("select")
        .setDescription("Выберите голос из списка")
        .addChoices(...voiceChoices),
    )
    .addStringOption((option) =>
      option
        .setName("fish_id")
        .setDescription("ID голоса из каталога Fish Audio")
        .setMaxLength(64),
    ),

  new SlashCommandBuilder()
    .setName("fishvoice")
    .setDescription("Выбрать личный голос Fish Audio по ID")
    .addStringOption((option) =>
      option
        .setName("id")
        .setDescription("Вставьте 32-символьный ID голоса Fish Audio")
        .setRequired(true)
        .setMaxLength(64),
    ),

  new SlashCommandBuilder()
    .setName("settings")
    .setDescription("Настроить ваш голос и скорость речи")
    .addStringOption((option) =>
      option
        .setName("voice")
        .setDescription("Ваш голос")
        .addChoices(...voiceChoices),
    )
    .addNumberOption((option) =>
      option
        .setName("speed")
        .setDescription("Скорость речи: 0.5–2.0 (обычная — 1.0)")
        .setMinValue(0.5)
        .setMaxValue(2),
    )
    .addIntegerOption((option) =>
      option
        .setName("pitch")
        .setDescription("Тон голоса: от -50% до +50%")
        .setMinValue(-50)
        .setMaxValue(50),
    )
    .addIntegerOption((option) =>
      option
        .setName("volume")
        .setDescription("Громкость: 20–100%")
        .setMinValue(20)
        .setMaxValue(100),
    ),

  new SlashCommandBuilder()
    .setName("admin")
    .setDescription("Открыть панель управления TTS")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Пропустить текущую озвучку (только администраторы)")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName("help")
    .setDescription("Показать справку по боту и авто-озвучке"),
];

function buildAdminPanel(guildId) {
  const guild = settings.getGuild(guildId);
  const enabled = (value) => (value ? "🟢 Включено" : "🔴 Выключено");
  const embed = new EmbedBuilder()
    .setColor(guild.autoTts ? 0x57f287 : 0xed4245)
    .setTitle("⚙️ Панель управления TTS")
    .setDescription(
      "Настройки применяются сразу и сохраняются после перезапуска.",
    )
    .addFields(
      { name: "🎙️ Автоозвучка", value: enabled(guild.autoTts), inline: true },
      {
        name: "👤 Имя автора",
        value: enabled(guild.readAuthorName),
        inline: true,
      },
      {
        name: "🔇 Только без микрофона",
        value: enabled(guild.readOnlyMuted),
        inline: true,
      },
      {
        name: "🎙️ Смайлик-реакция",
        value: enabled(guild.reactionEnabled),
        inline: true,
      },
      {
        name: "🚪 Автоотключение",
        value: enabled(guild.autoDisconnect),
        inline: true,
      },
      {
        name: "⏱️ Объединение",
        value: `${guild.mergeDelayMs / 1000} сек. тишины`,
        inline: true,
      },
      {
        name: "📝 Лимит текста",
        value: `${guild.maxTextLength} символов`,
        inline: true,
      },
      { name: "🗄️ Хранение", value: "SQLite • WAL • persistent", inline: true },
    );
  const r1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tts_admin:autoTts")
      .setLabel("Озвучивать автоматически")
      .setEmoji("🎙️")
      .setStyle(guild.autoTts ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("tts_admin:readAuthorName")
      .setLabel("Указывать автора")
      .setEmoji("👤")
      .setStyle(
        guild.readAuthorName ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
  );

  const r2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tts_admin:readOnlyMuted")
      .setLabel("Только заглушенные")
      .setEmoji("🔇")
      .setStyle(
        guild.readOnlyMuted ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
    new ButtonBuilder()
      .setCustomId("tts_admin:reactionEnabled")
      .setLabel("Реакция")
      .setEmoji("🎙️")
      .setStyle(
        guild.reactionEnabled ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
  );

  const r3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("tts_admin:autoDisconnect")
      .setLabel("Отключаться автоматически")
      .setEmoji("🚪")
      .setStyle(
        guild.autoDisconnect ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
  );

  // const row = new ActionRowBuilder().addComponents(
  //   new ButtonBuilder()
  //     .setCustomId("tts_admin:autoTts")
  //     .setLabel("Озвучивать автоматически")
  //     .setEmoji("🎙️")
  //     .setStyle(guild.autoTts ? ButtonStyle.Success : ButtonStyle.Secondary),
  //   new ButtonBuilder()
  //     .setCustomId("tts_admin:readAuthorName")
  //     .setLabel("Указывать автора")
  //     .setEmoji("👤")
  //     .setStyle(
  //       guild.readAuthorName ? ButtonStyle.Primary : ButtonStyle.Secondary,
  //     ),
  //   new ButtonBuilder()
  //     .setCustomId("tts_admin:readOnlyMuted")
  //     .setLabel("Только заглушенные")
  //     .setEmoji("🔇")
  //     .setStyle(
  //       guild.readOnlyMuted ? ButtonStyle.Primary : ButtonStyle.Secondary,
  //     ),
  //   new ButtonBuilder()
  //     .setCustomId("tts_admin:reactionEnabled")
  //     .setLabel("Реакция")
  //     .setEmoji("🎙️")
  //     .setStyle(
  //       guild.reactionEnabled ? ButtonStyle.Primary : ButtonStyle.Secondary,
  //     ),
  //   new ButtonBuilder()
  //     .setCustomId("tts_admin:autoDisconnect")
  //     .setLabel("Отключаться автоматически")
  //     .setEmoji("🚪")
  //     .setStyle(
  //       guild.autoDisconnect ? ButtonStyle.Primary : ButtonStyle.Secondary,
  //     ),
  // );
  const delayRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("tts_admin_select:mergeDelayMs")
      .setPlaceholder("⏱️ Пауза для склейки сообщений")
      .addOptions(
        [500, 1000, 1500, 2500, 4000].map((value) => ({
          label: `${value / 1000} сек.`,
          value: String(value),
          default: guild.mergeDelayMs === value,
        })),
      ),
  );
  const lengthRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("tts_admin_select:maxTextLength")
      .setPlaceholder("📝 Максимальная длина текста")
      .addOptions(
        [100, 200, 350, 500, 1000].map((value) => ({
          label: `${value} символов`,
          value: String(value),
          default: guild.maxTextLength === value,
        })),
      ),
  );
  return { embeds: [embed], components: [r1, r2, r3, delayRow, lengthRow] };
}

function buildUserPanel(userId) {
  const user = settings.getUser(userId);
  const voiceEntry = Object.entries(config.availableVoices).find(
    ([, item]) => item.voice === user.voice,
  );
  const fishVoice = isFishVoice(user.voice);
  const voiceName = fishVoice
    ? `Fish Audio · ${user.voice.slice(FISH_VOICE_PREFIX.length)}`
    : voiceEntry?.[1].name || user.voice;
  const embed = new EmbedBuilder()
    .setColor(0x9b59b6)
    .setTitle("🎧 Мой TTS-профиль")
    .setDescription("Все параметры личные и сохраняются в SQLite.")
    .addFields(
      { name: "🎙️ Голос", value: voiceName, inline: true },
      { name: "⏩ Скорость", value: `${user.rate}×`, inline: true },
      {
        name: "🎵 Тон",
        value: fishVoice ? "Недоступен в Fish Audio" : `${user.pitch > 0 ? "+" : ""}${user.pitch}%`,
        inline: true,
      },
      { name: "🔊 Громкость", value: `${user.volume}%`, inline: true },
    );
  const select = (id, placeholder, values, current, suffix = "") =>
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`tts_user:${id}`)
        .setPlaceholder(placeholder)
        .addOptions(
          values.map((value) => ({
            label: `${value}${suffix}`,
            value: String(value),
            default: Number(current) === Number(value),
          })),
        ),
    );
  const voiceRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("tts_user:voice")
      .setPlaceholder("🎙️ Выберите голос")
      .addOptions(
        Object.entries(config.availableVoices).map(([key, item]) => ({
          label: item.name,
          value: key,
          default: item.voice === user.voice,
        })),
      ),
  );
  return {
    embeds: [embed],
    components: [
      voiceRow,
      select(
        "rate",
        "⏩ Скорость",
        [0.5, 0.75, 1, 1.25, 1.5, 2],
        user.rate,
        "×",
      ),
      select("pitch", "🎵 Тон", [-40, -20, 0, 20, 40], user.pitch, "%"),
      select("volume", "🔊 Громкость", [20, 40, 60, 80, 100], user.volume, "%"),
    ],
  };
}

/**
 * Register Slash Commands globally via REST API.
 */
async function registerSlashCommands(clientId, token, guildIds) {
  const rest = new REST({ version: "10" }).setToken(token);
  const commandData = commands.map((command) => command.toJSON());

  try {
    console.log("🔄 Регистрация слеш-команд (/)...");
    const registered = await rest.put(Routes.applicationCommands(clientId), {
      body: commandData,
    });
    console.log("✅ Глобальные команды Discord:", registered.map(({ name }) => `/${name}`).join(", "));
  } catch (error) {
    console.error("❌ Ошибка при регистрации слеш-команд:", error);
  }

  await registerGuildCommands(clientId, rest, guildIds);
}

async function registerGuildCommands(clientId, rest, guildIds) {
  // cache.keys() is a single-use iterator. Both commands need the same servers.
  const ids = Array.from(guildIds);
  const localCommands = commands.filter(c => ["blacklist", "fishvoice"].includes(c.name));
  await Promise.all(localCommands.map(async command => {
    const body = command.toJSON();
    const results = await Promise.allSettled(ids.map(guildId =>
      rest.post(Routes.applicationGuildCommands(clientId, guildId), { body }),
    ));
    let confirmed = 0;
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        console.error(`[Discord] Ошибка регистрации /${body.name} на ${ids[index]}:`, result.reason.message);
        continue;
      }
      const saved = result.value;
      if (saved.name === body.name && body.options.every(option =>
        saved.options?.some(o => o.name === option.name && o.type === option.type &&
          (!option.required || o.required))
      )) confirmed++;
    }
    console.log(`[Discord] /${body.name} зарегистрирована на серверах: ${confirmed}/${ids.length}`);
  }));
}

/**
 * Handle incoming Slash Command Interactions.
 */
async function handleSlashCommand(interaction, onBlocked) {
  if (interaction.isButton() && interaction.customId.startsWith("tts_admin:")) {
    if (
      !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
    ) {
      return interaction.reply({
        content: "❌ Эта панель доступна только администраторам.",
        flags: MessageFlags.Ephemeral,
      });
    }
    const key = interaction.customId.split(":")[1];
    const guild = settings.getGuild(interaction.guildId);
    settings.updateGuild(interaction.guildId, { [key]: !guild[key] });
    return interaction.update(buildAdminPanel(interaction.guildId));
  }

  if (
    interaction.isStringSelectMenu() &&
    interaction.customId.startsWith("tts_admin_select:")
  ) {
    if (
      !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
    ) {
      return interaction.reply({
        content: "❌ Эта панель доступна только администраторам.",
        flags: MessageFlags.Ephemeral,
      });
    }
    const key = interaction.customId.split(":")[1];
    settings.updateGuild(interaction.guildId, {
      [key]: Number(interaction.values[0]),
    });
    return interaction.update(buildAdminPanel(interaction.guildId));
  }

  if (
    interaction.isStringSelectMenu() &&
    interaction.customId.startsWith("tts_user:")
  ) {
    const key = interaction.customId.split(":")[1];
    const rawValue = interaction.values[0];
    const value =
      key === "voice"
        ? config.availableVoices[rawValue]?.voice
        : Number(rawValue);
    if (value === undefined) {
      return interaction.reply({
        content: "❌ Неверная настройка.",
        flags: MessageFlags.Ephemeral,
      });
    }
    settings.updateUser(interaction.user.id, { [key]: value });
    return interaction.update(buildUserPanel(interaction.user.id));
  }

  if (!interaction.isChatInputCommand()) return;

  const { commandName, options, guildId, member } = interaction;

  switch (commandName) {
    case "blacklist": {
      const reply = content => interaction.reply({
        content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
      });
      if (!guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return reply("Управлять чёрным списком могут только администраторы сервера.");
      }
      const action = options.getSubcommand();
      const { blacklist } = settings;
      if (action === "list") {
        const page = options.getInteger("page") ?? 1;
        const entries = blacklist.page(guildId, page);
        if (!entries.length) return reply(page === 1 ? "Чёрный список пуст." : "На этой странице нет участников.");
        const lines = entries.slice(0, 20).map(({ user_id: id, locked_by }) =>
          `${locked_by ? "🔒 " : ""}<@${id}> · \`${id}\``);
        if (entries.length > 20) lines.push(`Далее: \`/blacklist list page:${page + 1}\``);
        return reply([`**Чёрный список · стр. ${page}**`, ...lines].join("\n"));
      }
      const user = options.getUser("user", true);
      if (action === "add") {
        const result = blacklist.add(guildId, user.id, interaction.user.id);
        if (result === "exists") return reply(`<@${user.id}> уже в чёрном списке.`);
        onBlocked(guildId, user.id);
        if (result === "locked") return reply(`🔒 Озвучка <@${user.id}> отключена на этом сервере. Снять запрет можете только вы.`);
        return reply(`Озвучка <@${user.id}> отключена на этом сервере.`);
      }
      if (action === "remove") {
        const result = blacklist.remove(guildId, user.id, interaction.user.id);
        if (result === "locked") return reply("🔒 Снять запрет может только тот, кто его закрепил.");
        return reply(result === "removed"
          ? `Озвучка <@${user.id}> снова разрешена на этом сервере.`
          : `<@${user.id}> нет в чёрном списке.`);
      }
      return;
    }
    case "join": {
      const voiceChannel = member?.voice?.channel;
      if (!voiceChannel) {
        return interaction.reply({
          content: "❌ Вы должны находиться в голосовом канале!",
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply();
      try {
        await playerManager.joinChannel(voiceChannel);
        return interaction.editReply(
          `🔊 Подключился к каналу **${voiceChannel.name}**!`,
        );
      } catch (err) {
        return interaction.editReply(`❌ Ошибка подключения: ${err.message}`);
      }
    }

    case "leave": {
      const disconnected = playerManager.leaveChannel(guildId);
      if (!disconnected) {
        return interaction.reply({
          content: "ℹ️ Бот сейчас не подключен к голосовому каналу.",
          flags: MessageFlags.Ephemeral,
        });
      }
      return interaction.reply("👋 Отключился от голосового канала.");
    }

    case "say": {
      const blocked = () => settings.blacklist.has(guildId, interaction.user.id);
      const denied = "Вам отключили озвучку на этом сервере.";
      if (guildId && blocked()) return interaction.reply({ content: denied, flags: MessageFlags.Ephemeral });
      const state = playerManager.getState(guildId);
      if (!state || !state.connection) {
        return interaction.reply({
          content:
            "❌ Бот не подключен к голосовому каналу. Используйте `/join`!",
          flags: MessageFlags.Ephemeral,
        });
      }

      const rawText = options.getString("text");
      const guildSettings = settings.getGuild(guildId);
      const sanitized = sanitizeTextWithDiagnostics(rawText, guildSettings.maxTextLength);
      const cleanText = sanitized.text;

      if (!cleanText) {
        logSanitizerDrop("slash-say", sanitized, rawText);
        return interaction.reply({
          content: "❌ Укажите корректный текст для озвучки!",
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply();
      if (blocked()) return interaction.editReply(denied);
      const userSettings = settings.getUser(interaction.user.id);
      const authorName = guildSettings.readAuthorName
        ? member.displayName
        : null;
      const success = await playerManager.enqueue(
        guildId,
        cleanText,
        authorName,
        userSettings,
        { userId: interaction.user.id },
      );

      if (success) {
        return interaction.editReply(
          `🗣️ Добавлено в очередь озвучки: "${cleanText}"`,
        );
      } else {
        return interaction.editReply(
          "❌ Ошибка при добавлении в очередь озвучки.",
        );
      }
    }

    case "voice":
    case "fishvoice": {
      const dedicatedCommand = commandName === "fishvoice";
      const selectedVoice = dedicatedCommand ? null : options.getString("select");
      const fishId = dedicatedCommand ? options.getString("id", true) : options.getString("fish_id");
      if (selectedVoice && fishId !== null) {
        return interaction.reply({
          content: "Укажите только один параметр: `select` или `fish_id`.",
          flags: MessageFlags.Ephemeral,
        });
      }

      let voiceName = config.availableVoices[selectedVoice]?.voice;
      if (fishId !== null) {
        const id = fishId.trim().toLowerCase();
        if (!FISH_VOICE_ID.test(id)) {
          return interaction.reply({
            content: "ID голоса Fish Audio должен состоять из 32 символов: цифр и букв a–f.",
            flags: MessageFlags.Ephemeral,
          });
        }
        voiceName = FISH_VOICE_PREFIX + id;
      }
      if (voiceName) settings.updateUser(interaction.user.id, { voice: voiceName });

      return interaction.reply({
        ...buildUserPanel(interaction.user.id),
        content: fishId !== null && !getFishAudioKey()
          ? "ID сохранён. Сейчас звучит стандартный голос. Для Fish Audio администратору бота нужно добавить `FISH_API_KEY`."
          : undefined,
        flags: MessageFlags.Ephemeral,
      });
    }

    case "settings": {
      const selectedVoice = options.getString("voice");
      const selectedSpeed = options.getNumber("speed");
      const selectedPitch = options.getInteger("pitch");
      const selectedVolume = options.getInteger("volume");
      const changes = {};
      if (selectedVoice)
        changes.voice = config.availableVoices[selectedVoice].voice;
      if (selectedSpeed !== null) changes.rate = selectedSpeed;
      if (selectedPitch !== null) changes.pitch = selectedPitch;
      if (selectedVolume !== null) changes.volume = selectedVolume;
      if (Object.keys(changes).length)
        settings.updateUser(interaction.user.id, changes);
      return interaction.reply({
        ...buildUserPanel(interaction.user.id),
        flags: MessageFlags.Ephemeral,
      });
    }

    case "admin": {
      if (
        !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      ) {
        return interaction.reply({
          content: "❌ Нужно право Administrator.",
          flags: MessageFlags.Ephemeral,
        });
      }
      return interaction.reply({
        ...buildAdminPanel(guildId),
        flags: MessageFlags.Ephemeral,
      });
    }

    case "skip": {
      if (
        !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      ) {
        return interaction.reply({
          content: "❌ Пропускать озвучку могут только администраторы.",
          flags: MessageFlags.Ephemeral,
        });
      }
      playerManager.skip(guildId);
      return interaction.reply("⏭️ Пропущено.");
    }

    case "help": {
      const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle("🎙️ TTS Voice Bot (Бесплатный Нейросетевой TTS)")
        .setDescription(
          "Бот автоматически озвучивает в голосовом канале сообщения участников (например, у кого выключен микрофон!).",
        )
        .addFields(
          {
            name: "`/join`",
            value: "Подключить бота к вашему голосовому каналу",
          },
          { name: "`/leave`", value: "Отключить бота от голосового канала" },
          {
            name: "`/say <текст>`",
            value: "Озвучить произвольный текст в канале",
          },
          {
            name: "`/voice`",
            value: "Выбрать личный голос из списка",
          },
          { name: "`/fishvoice id:<ID>`", value: "Выбрать личный голос Fish Audio по ID" },
          { name: "`/settings`", value: "Ваши личные голос и скорость речи" },
          { name: "`/admin`", value: "Панель управления для администраторов" },
          { name: "`/blacklist add | remove | list`", value: "Запретить или разрешить озвучку участника, посмотреть список (администраторы)" },
          { name: "`/skip`", value: "Пропустить текущую озвучку" },
          { name: "`/help`", value: "Показать эту справку" },
        )
        .setFooter({
          text: "💡 Авто-озвучка: Отправьте обычное текстовое сообщение в чат, когда вы в голосовом канале с ботом!",
        });

      return interaction.reply({ embeds: [embed] });
    }

    default:
      break;
  }
}

module.exports = {
  commands,
  registerSlashCommands,
  registerGuildCommands,
  handleSlashCommand,
};
