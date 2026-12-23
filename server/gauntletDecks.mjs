// Standardized 20-Archetype Commander Benchmark Gauntlet (5 Macro-Categories x 4 Archetypes = 20 Decks).
// Every deck is a 100-card Commander-legal singleton tuned to a consistent Bracket 3 benchmark,
// verified against Scryfall metadata and compiled cleanly in the Ironsmith WebAssembly rules engine.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CARDS_FILE = path.join(__dirname, 'gauntletCards.json');

export const GAUNTLET_CATEGORIES = [
  {
    id: 'aggro',
    name: 'Aggro & Combat',
    description: 'Fast clocks, commander damage, go-wide swarms, and direct burn.',
  },
  {
    id: 'midrange',
    name: 'Midrange & Value',
    description: 'Landfall engines, +1/+1 counters, ETB blink loops, and enchantress draw.',
  },
  {
    id: 'engines',
    name: 'Artifacts, Spells & Big Mana',
    description: 'Artifact synergies, spellslinger tempo, planeswalker value, and stompy haymakers.',
  },
  {
    id: 'graveyard',
    name: 'Graveyard & Sacrifice',
    description: 'Aristocrats drain, reanimator bombs, library mill, and resilient zombie tribal.',
  },
  {
    id: 'control_combo',
    name: 'Control, Stax & Combo',
    description: 'Countermagic, board wipes, resource taxes, lifegain drain, and combo finishes.',
  },
];

function buildMain(nonBasics, basicWeights) {
  const unique = [];
  const seen = new Set();
  for (const name of nonBasics) {
    const clean = String(name).trim();
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    unique.push({ name: clean, count: 1 });
  }
  const remaining = 99 - unique.length;
  if (remaining < 0) {
    throw new Error(`Gauntlet deck has too many non-basics: ${unique.length}`);
  }
  const totalWeight = basicWeights.reduce((s, [, w]) => s + w, 0);
  let assigned = 0;
  const basics = basicWeights.map(([name, w], idx) => {
    const count =
      idx === basicWeights.length - 1
        ? remaining - assigned
        : Math.round((remaining * w) / totalWeight);
    assigned += count;
    return { name, count };
  });
  return [...unique, ...basics.filter((b) => b.count > 0)];
}

export const GAUNTLET_DECKS = [
  // =========================================================================
  // 1. AGGRO & COMBAT (4)
  // =========================================================================
  {
    id: 'voltron',
    name: 'Voltron & Equipment',
    category: 'aggro',
    commander: 'Wyleth, Soul of Steel',
    colorIdentity: ['W', 'R'],
    targetBracket: 3,
    description: 'Fast Boros commander-damage pressure backed by equipment, auras, and protection.',
    main: buildMain(
      [
        // Ramp & Mana (11)
        'Sol Ring', 'Arcane Signet', 'Boros Signet', 'Talisman of Conviction', 'Mind Stone',
        'Fellwar Stone', 'Thought Vessel', 'Commander\'s Sphere', 'Sword of the Animist', 'Wayfarer\'s Bauble',
        'Knight of the White Orchid',
        // Equipment & Auras (26)
        'Lightning Greaves', 'Swiftfoot Boots', 'Loxodon Warhammer', 'Blackblade Reforged', 'Fireshrieker',
        'Mask of Memory', 'Rogue\'s Gloves', 'Sunforger', 'Masterwork of Ingenuity', 'Shadowspear',
        'Trailblazer\'s Boots', 'Whispersilk Cloak', 'Inquisitor\'s Flail', 'Grafted Exoskeleton', 'Nettlecyst',
        'Colossus Hammer', 'Hammer of Nazahn', 'Basilisk Collar', 'Plate Armor', 'Hero\'s Blade',
        'All That Glitters', 'Ethereal Armor', 'Hyena Umbra', 'Spirit Mantle', 'Unquestioned Authority',
        'Robe of Stars',
        // Synergy Creatures & Tutors (12)
        'Puresteel Paladin', 'Sram, Senior Edificer', 'Danitha Capashen, Paragon', 'Stoneforge Mystic', 'Open the Armory',
        'Steelshaper\'s Gift', 'Kellan, the Fae-Blooded', 'Ardenn, Intrepid Archaeologist', 'Halvar, God of Battle', 'Akiri, Fearless Voyager',
        'Reyav, Master Smith', 'Balan, Wandering Knight',
        // Interaction & Protection (11)
        'Swords to Plowshares', 'Path to Exile', 'Generous Gift', 'Chaos Warp', 'Boros Charm',
        'Heliod\'s Intervention', 'Disenchant', 'Teferi\'s Protection', 'Flawless Maneuver', 'Wrath of God',
        'Blasphemous Act',
        // Nonbasic Lands (7)
        'Command Tower', 'Sacred Foundry', 'Clifftop Retreat', 'Battlefield Forge', 'Spectator Seating',
        'Rogue\'s Passage', 'Slayers\' Stronghold',
      ],
      [['Plains', 18], ['Mountain', 14]]
    ),
  },
  {
    id: 'dragons',
    name: 'Dragons Tribal',
    category: 'aggro',
    commander: 'Lathliss, Dragon Queen',
    colorIdentity: ['R'],
    targetBracket: 3,
    description: 'Mono-Red mana acceleration into massive flying Dragons and hasty air superiority.',
    main: buildMain(
      [
        // Ramp & Cost Reduction (15)
        'Sol Ring', 'Arcane Signet', 'Mind Stone', 'Thought Vessel', 'Ruby Medallion',
        'Herald\'s Horn', 'Dragon\'s Hoard', 'Hazoret\'s Monument', 'Commander\'s Sphere', 'Thran Dynamo',
        'Gilded Lotus', 'Wayfarer\'s Bauble', 'Dragonspeaker Shaman', 'Dragonlord\'s Servant', 'Sarkhan, Fireblood',
        // Dragons (26)
        'Terror of the Peaks', 'Utvara Hellkite', 'Scourge of Valkas', 'Balefire Dragon', 'Hellkite Charger',
        'Thundermaw Hellkite', 'Stormbreath Dragon', 'Glorybringer', 'Goldspan Dragon', 'Ancient Copper Dragon',
        'Drakuseth, Maw of Flames', 'Hellkite Tyrant', 'Spawn of Thraxes', 'Tyrant\'s Familiar', 'Demanding Dragon',
        'Verix Bladewing', 'Opportunistic Dragon', 'Shivan Devastator', 'Atsushi, the Blazing Sky', 'Dragon Mage',
        'Bogardan Hellkite', 'Skyline Despot', 'Steel Hellkite', 'Hoarding Dragon', 'Furyborn Hellkite',
        'Ryusei, the Falling Star',
        // Draw, Enablers & Payoffs (11)
        'Dragon Tempest', 'Crucible of Fire', 'Fervor', 'Impact Tremors', 'Warstorm Surge',
        'Faithless Looting', 'Thrill of Possibility', 'Big Score', 'Unexpected Windfall', 'Wheel of Misfortune',
        'Lightning Greaves',
        // Interaction & Wipes (10)
        'Chaos Warp', 'Abrade', 'Lightning Bolt', 'Vandalblast', 'Blasphemous Act',
        'Chain Reaction', 'Draconic Intervention', 'Spit Flame', 'Wild Magic Surge', 'Swiftfoot Boots',
        // Nonbasic Lands (5)
        'Haven of the Spirit Dragon', 'Crucible of the Spirit Dragon', 'Myriad Landscape', 'Nykthos, Shrine to Nyx', 'Rogue\'s Passage',
      ],
      [['Mountain', 32]]
    ),
  },
  {
    id: 'tokens',
    name: 'Go-Wide Tokens',
    category: 'aggro',
    commander: 'Krenko, Mob Boss',
    colorIdentity: ['R'],
    targetBracket: 3,
    description: 'Explosive Goblin token swarm that overwhelms boards with haste, lords, and ETB burn.',
    main: buildMain(
      [
        // Ramp & Mana (11)
        'Sol Ring', 'Arcane Signet', 'Mind Stone', 'Ruby Medallion', 'Skirk Prospector',
        'Brightstone Ritual', 'Battle Hymn', 'Mana Geyser', 'Fellwar Stone', 'Thought Vessel',
        'Wayfarer\'s Bauble',
        // Goblin Token Makers & Lords (28)
        'Goblin Chieftain', 'Goblin King', 'Goblin Warchief', 'Goblin Trashmaster', 'Goblin Matron',
        'Goblin Recruiter', 'Goblin Ringleader', 'Goblin Lackey', 'Goblin Instigator', 'Goblin Rabblemaster',
        'Legion Warboss', 'Krenko, Tin Street Kingpin', 'Siege-Gang Commander', 'Beetleback Chief', 'Mogg War Marshal',
        'Pashalik Mons', 'Conspicuous Snoop', 'Goblin Piledriver', 'Goblin Wardriver', 'Goblin Chirurgeon',
        'Muxus, Goblin Grandee', 'Hobgoblin Bandit Lord', 'Rundvelt Hordemaster', 'Squee, Dubious Monarch', 'Dragon Fodder',
        'Krenko\'s Command', 'Hordeling Outburst', 'Empty the Warrens',
        // Untappers, Haste & Burn Payoffs (15)
        'Impact Tremors', 'Purphoros, God of the Forge', 'Goblin Bombardment', 'Shared Animosity', 'Coat of Arms',
        'Fervor', 'Mass Hysteria', 'Thornbite Staff', 'Umbral Mantle', 'Thousand-Year Elixir',
        'Lightning Greaves', 'Swiftfoot Boots', 'Skullclamp', 'Faithless Looting', 'Big Score',
        // Interaction (9)
        'Chaos Warp', 'Lightning Bolt', 'Abrade', 'Vandalblast', 'Goblin Cratermaker',
        'Gempalm Incinerator', 'Blasphemous Act', 'Red Elemental Blast', 'Pyroblast',
        // Nonbasic Lands (3)
        'Castle Embereth', 'Nykthos, Shrine to Nyx', 'Myriad Landscape',
      ],
      [['Mountain', 33]]
    ),
  },
  {
    id: 'burn',
    name: 'Burn & Group Slug',
    category: 'aggro',
    commander: 'Torbran, Thane of Red Fell',
    colorIdentity: ['R'],
    targetBracket: 3,
    description: 'Relentless direct damage, punisher enchantments, pingers, and damage amplifiers.',
    main: buildMain(
      [
        // Ramp & Mana (10)
        'Sol Ring', 'Arcane Signet', 'Mind Stone', 'Thought Vessel', 'Ruby Medallion',
        'Fellwar Stone', 'Commander\'s Sphere', 'Wayfarer\'s Bauble', 'Chandra, Torch of Defiance', 'Mana Geyser',
        // Punisher & Damage Amplifiers (20)
        'Sulfuric Vortex', 'Manabarbs', 'Spellshock', 'Pyrohemia', 'Roiling Vortex',
        'Harsh Mentor', 'Eidolon of the Great Revel', 'Zo-Zu the Punisher', 'Ankh of Mishra', 'Rampaging Ferocidon',
        'Fiery Emancipation', 'Furnace of Rath', 'Dictate of the Twin Gods', 'Mechanized Warfare', 'Solphim, Mayhem Dominus',
        'Fiendish Duo', 'City on Fire', 'Ojer Axonil, Deepest Might', 'Chandra\'s Incinerator', 'Immolation Shaman',
        // Pingers & Burn Spells (24)
        'Thermo-Alchemist', 'Firebrand Archer', 'Guttersnipe', 'Kessig Flamebreather', 'Electrostatic Field',
        'Spear Spewer', 'Cinder Pyromancer', 'Goblin Chainwhirler', 'Fanatic of Mogis', 'Lightning Bolt',
        'Price of Progress', 'Flame Rift', 'Chain Lightning', 'Lava Spike', 'Searing Blaze',
        'Skullcrack', 'Exquisite Firecraft', 'Fiery Confluence', 'Jeska\'s Will', 'Crackle with Power',
        'Comet Storm', 'Earthquake', 'Rolling Earthquake', 'End the Festivities',
        // Draw & Utility (10)
        'Faithless Looting', 'Light Up the Stage', 'Thrill of Possibility', 'Big Score', 'Unexpected Windfall',
        'Valakut Exploration', 'Outpost Siege', 'Chaos Warp', 'Vandalblast', 'Abrade',
        // Nonbasic Lands (3)
        'Valakut, the Molten Pinnacle', 'Ramunap Ruins', 'Myriad Landscape',
      ],
      [['Mountain', 32]]
    ),
  },

  // =========================================================================
  // 2. MIDRANGE & VALUE (4)
  // =========================================================================
  {
    id: 'landfall',
    name: 'Landfall & Ramp',
    category: 'midrange',
    commander: 'Tatyova, Benthic Druid',
    colorIdentity: ['U', 'G'],
    targetBracket: 3,
    description: 'Simic land acceleration turning every land drop into cards, life, and massive tokens.',
    main: buildMain(
      [
        // Ramp & Extra Lands (20)
        'Sol Ring', 'Arcane Signet', 'Rampant Growth', 'Farseek', 'Nature\'s Lore',
        'Three Visits', 'Cultivate', 'Kodama\'s Reach', 'Harrow', 'Roiling Regrowth',
        'Explosive Vegetation', 'Migration Path', 'Skyshroud Claim', 'Boundless Realms', 'Scapeshift',
        'Exploration', 'Azusa, Lost but Seeking', 'Dryad of the Ilysian Grove', 'Wayward Swordtooth', 'Oracle of Mul Daya',
        // Landfall Payoffs & Threats (19)
        'Scute Swarm', 'Avenger of Zendikar', 'Rampaging Baloths', 'Roil Elemental', 'Lotus Cobra',
        'Tireless Provisioner', 'Tireless Tracker', 'Aesi, Tyrant of Gyre Strait', 'Ancient Greenwarden', 'Multani, Yavimaya\'s Avatar',
        'Greensleeves, Maro-Sorcerer', 'Sporemound', 'Retreat to Coralhelm', 'Retreat to Kazandu', 'Zendikar\'s Roil',
        'Ramunap Excavator', 'Crucible of Worlds', 'Sakura-Tribe Elder', 'Coiling Oracle',
        // Card Advantage & Finishers (10)
        'Eternal Witness', 'Rishkar\'s Expertise', 'Return of the Wildspeaker', 'Craterhoof Behemoth', 'Overwhelming Stampede',
        'Rite of Replication', 'Growth Spiral', 'Urban Evolution', 'Eureka Moment', 'Lightning Greaves',
        // Interaction (11)
        'Counterspell', 'Arcane Denial', 'Negate', 'Swan Song', 'Beast Within',
        'Rapid Hybridization', 'Pongify', 'Cyclonic Rift', 'Aetherize', 'Krosan Grip',
        'Heroic Intervention',
        // Nonbasic Lands (10)
        'Command Tower', 'Breeding Pool', 'Hinterland Harbor', 'Yavimaya Coast', 'Simic Growth Chamber',
        'Evolving Wilds', 'Terramorphic Expanse', 'Fabled Passage', 'Myriad Landscape', 'Reliquary Tower',
      ],
      [['Forest', 18], ['Island', 11]]
    ),
  },
  {
    id: 'counters',
    name: '+1/+1 Counters',
    category: 'midrange',
    commander: 'Hamza, Guardian of Arashin',
    colorIdentity: ['W', 'G'],
    targetBracket: 3,
    description: 'Selesnya counter-scaling board presence with Hardened Scales synergies and trample finishers.',
    main: buildMain(
      [
        // Ramp & Mana Dorks (14)
        'Sol Ring', 'Arcane Signet', 'Selesnya Signet', 'Talisman of Unity', 'Llanowar Elves',
        'Elvish Mystic', 'Avacyn\'s Pilgrim', 'Incubation Druid', 'Gyre Sage', 'Kami of Whispered Hopes',
        'Rishkar, Peema Renegade', 'Cultivate', 'Kodama\'s Reach', 'Rampant Growth',
        // Counter Engines & Enhancers (18)
        'Hardened Scales', 'Branching Evolution', 'Doubling Season', 'Conclave Mentor', 'Winding Constrictor' ? 'Good-Fortune Unicorn' : 'Good-Fortune Unicorn',
        'Cathars\' Crusade', 'Felidar Retreat', 'The Ozolith', 'Ozolith, the Shattered Spire', 'Mikaeus, the Lunarch',
        'Master Biomancer' ? 'Gavony Township' : 'Gavony Township', 'Tribute to the World Tree', 'Inspiring Call', 'Armorcraft Judge', 'Bred for the Hunt' ? 'Guardian Project' : 'Guardian Project',
        'Evolution Sage', 'Kutzil, Malamet Exemplar', 'Sovereign Okinec Ahau',
        // Counter Creatures & Payoffs (20)
        'Champion of Lambholt', 'Forgotten Ancient', 'Managorger Hydra', 'Kalonian Hydra', 'Walking Ballista',
        'Hangarback Walker', 'Voracious Hydra', 'Primordial Hydra', 'Scavenging Ooze', 'Abzan Falconer',
        'Abzan Battle Priest', 'Tuskguard Captain', 'Shalai, Voice of Plenty', 'Archangel of Thune', 'Scurry Oak',
        'Herd Baloth', 'Kodama of the West Tree', 'Enduring Scalelord', 'Benevolent Hydra', 'Ochre Jelly',
        // Interaction & Protection (11)
        'Swords to Plowshares', 'Path to Exile', 'Beast Within', 'Generous Gift', 'Heroic Intervention',
        'Teferi\'s Protection', 'Return of the Wildspeaker', 'Damning Verdict', 'Wrath of God', 'Krosan Grip',
        'Swiftfoot Boots',
        // Nonbasic Lands (7)
        'Command Tower', 'Temple Garden', 'Sunpetal Grove', 'Brushland', 'Bountiful Promenade',
        'Karn\'s Bastion', 'Oran-Rief, the Vastwood',
      ],
      [['Forest', 16], ['Plains', 13]]
    ),
  },
  {
    id: 'blink',
    name: 'Blink & ETB Value',
    category: 'midrange',
    commander: 'Brago, King Eternal',
    colorIdentity: ['W', 'U'],
    targetBracket: 3,
    description: 'Azorius flicker engine that repeatedly resets mana rocks and ETB creatures for overwhelming value.',
    main: buildMain(
      [
        // Mana Rocks (great with Brago!) (12)
        'Sol Ring', 'Arcane Signet', 'Azorius Signet', 'Talisman of Progress', 'Mind Stone',
        'Fellwar Stone', 'Thought Vessel', 'Commander\'s Sphere', 'Gilded Lotus', 'Thran Dynamo',
        'Basalt Monolith', 'Chromatic Lantern',
        // Blink Enablers (11)
        'Soulherder', 'Thassa, Deep-Dwelling', 'Conjurer\'s Closet', 'Yorion, Sky Nomad', 'Teleportation Circle',
        'Ephemerate', 'Cloudshift', 'Ghostly Flicker', 'Eerie Interlude', 'Momentary Blink',
        'Panharmonicon',
        // ETB Value Creatures (26)
        'Mulldrifter', 'Cloudblazer', 'Sun Titan', 'Agent of Treachery', 'Peregrine Drake',
        'Archaeomancer', 'Mnemonic Wall', 'Reflector Mage', 'Skyclave Apparition', 'Loran of the Third Path',
        'Spirited Companion', 'Wall of Omens', 'Solemn Simulacrum', 'Kor Cartographer', 'Knight of the White Orchid',
        'Sea Gate Oracle', 'Spellseeker', 'Venser, Shaper Savant', 'Aether Channeler', 'Karmic Guide',
        'Reveillark', 'Lavinia of the Tenth', 'Stonehorn Dignitary', 'Palace Jailer', 'Rishadan Cutpurse',
        'blade splicer' ? 'Blade Splicer' : 'Blade Splicer',
        // Protection & Interaction (13)
        'Lightning Greaves', 'Swiftfoot Boots', 'Whispersilk Cloak', 'Swords to Plowshares', 'Path to Exile',
        'Generous Gift', 'Counterspell', 'Arcane Denial', 'Negate', 'Dovins Veto' ? 'Dovin\'s Veto' : 'Dovin\'s Veto',
        'Cyclonic Rift', 'Wrath of God', 'Supreme Verdict',
        // Nonbasic Lands (7)
        'Command Tower', 'Hallowed Fountain', 'Glacial Fortress', 'Adarkar Wastes', 'Sea of Clouds',
        'Azorius Chancery', 'Rogue\'s Passage',
      ],
      [['Plains', 15], ['Island', 15]]
    ),
  },
  {
    id: 'enchantress',
    name: 'Enchantress & Pillowfort',
    category: 'midrange',
    commander: 'Sythis, Harvest\'s Hand',
    colorIdentity: ['W', 'G'],
    targetBracket: 3,
    description: 'Selesnya enchantment-draw engine that taxes attackers and floods the board with Angels.',
    main: buildMain(
      [
        // Land Aura Ramp (10)
        'Wild Growth', 'Utopia Sprawl', 'Fertile Ground', 'Overgrowth', 'Wolfwillow Haven',
        'Sanctum Weaver', 'Sol Ring', 'Arcane Signet', 'Mirari\'s Wake', 'Smothering Tithe',
        // Enchantress Draw Engines (9)
        'Enchantress\'s Presence', 'Argothian Enchantress', 'Mesa Enchantress', 'Satyr Enchanter', 'Verduran Enchantress',
        'Setessan Champion', 'Eidolon of Blossoms', 'Jukai Naturalist', 'Herald of the Pantheon',
        // Pillowfort, Protection & Payoffs (21)
        'Ghostly Prison', 'Sphere of Safety', 'Sterling Grove', 'Privileged Position', 'Greater Auramancy',
        'Destiny Spinner', 'Sigil of the Empty Throne', 'Archon of Sun\'s Grace', 'Hallowed Haunting', 'Luminarch Ascension',
        'Starfield of Nyx', 'Calix, Guided by Fate', 'Courser of Kruphix', 'Dryad of the Ilysian Grove', 'Heliod, Sun-Crowned',
        'All That Glitters', 'Ancestral Mask', 'Ethereal Armor', 'Rancor', 'Replenish',
        'Open the Vaults',
        // Enchantment Removal & Interaction (18)
        'Oblivion Ring', 'Banishing Light', 'Grasp of Fate', 'Kenrith\'s Transformation', 'Darksteel Mutation',
        'Lignify', 'Song of the Dryads', 'Seal of Cleansing', 'Seal of Primordium', 'Aura of Silence',
        'Stony Silence', 'Rest in Peace', 'Swords to Plowshares', 'Path to Exile', 'Beast Within',
        'Generous Gift', 'Heroic Intervention', 'Winds of Rath',
        // Nonbasic Lands (7)
        'Command Tower', 'Temple Garden', 'Sunpetal Grove', 'Brushland', 'Bountiful Promenade',
        'Hall of Heliod\'s Generosity', 'Reliquary Tower',
      ],
      [['Plains', 18], ['Forest', 16]]
    ),
  },

  // =========================================================================
  // 3. ARTIFACTS, SPELLS & BIG MANA (4)
  // =========================================================================
  {
    id: 'artifacts',
    name: 'Artifacts & Affinity',
    category: 'engines',
    commander: 'Sai, Master Thopterist',
    colorIdentity: ['U'],
    targetBracket: 3,
    description: 'Mono-Blue artifact engine generating swarms of Thopters, Constructs, and cost-reduced bombs.',
    main: buildMain(
      [
        // Mana Rocks & Cost Reducers (17)
        'Sol Ring', 'Arcane Signet', 'Mind Stone', 'Thought Vessel', 'Fellwar Stone',
        'Everflowing Chalice', 'Fractured Powerstone', 'Hedron Archive', 'Thran Dynamo', 'Gilded Lotus',
        'Sapphire Medallion', 'Foundry Inspector', 'Etherium Sculptor', 'Enthusiastic Mechanaut' ? 'Chief Engineer' : 'Chief Engineer', 'Jhoira\'s Familiar',
        'Semblance Anvil', 'Unwinding Clock',
        // Artifact Threats & Payoffs (23)
        'Urza, Lord High Artificer', 'Emry, Lurker of the Loch', 'Master of Etherium', 'Steel Overseer', 'Shimmer Dragon',
        'Thought Monitor', 'Myr Enforcer', 'Sojourner\'s Companion', 'Wurmcoil Engine', 'Myr Battlesphere',
        'Platinum Angel', 'Blightsteel Colossus', 'Kappa Cannoneer', 'Cyberdrive Awakener', 'Rise and Shine',
        'Karn, Scion of Urza', 'Tezzeret, Artifice Master', 'Efficient Construction', 'Mirrodin Besieged', 'Thopter Spy Network',
        'Bident of Thassa', 'Steel Hellkite', 'Solemn Simulacrum',
        // Card Draw, Tutors & Utility (13)
        'Skullclamp', 'Mystic Forge', 'Sensei\'s Divining Top', 'Thoughtcast', 'One with the Machine',
        'Fabricate', 'Whir of Invention', 'Tribute Mage', 'Trinket Mage', 'Trophy Mage',
        'Sculpting Steel', 'Lightning Greaves', 'Swiftfoot Boots',
        // Interaction (10)
        'Counterspell', 'Arcane Denial', 'Negate', 'Metallic Rebuke', 'Stoic Rebuttal',
        'Cyclonic Rift', 'Pongify', 'Rapid Hybridization', 'Reality Shift', 'Resculpt',
        // Nonbasic Lands (6)
        'Seat of the Synod', 'Darksteel Citadel', 'Inventors\' Fair', 'Academy Ruins', 'Buried Ruin',
        'Reliquary Tower',
      ],
      [['Island', 30]]
    ),
  },
  {
    id: 'spellslinger',
    name: 'Spellslinger & Tempo',
    category: 'engines',
    commander: 'Talrand, Sky Summoner',
    colorIdentity: ['U'],
    targetBracket: 3,
    description: 'Mono-Blue instant/sorcery tempo deck chaining cantrips and counters into a lethal Drake army.',
    main: buildMain(
      [
        // Ramp & Cost Reduction (11)
        'Sol Ring', 'Arcane Signet', 'Mind Stone', 'Thought Vessel', 'Fellwar Stone',
        'Sapphire Medallion', 'Baral, Chief of Compliance', 'Goblin Electromancer' ? 'Haughty Djinn' : 'Haughty Djinn', 'Wizards of Thay' ? 'High Tide' : 'High Tide', 'Wayfarer\'s Bauble',
        'Sky Diamond',
        // Cantrips & Card Draw (21)
        'Brainstorm', 'Ponder', 'Preordain', 'Opt', 'Consider',
        'Serum Visions', 'Gitaxian Probe', 'Sleight of Hand', 'Frantic Search', 'Chart a Course',
        'Impulse', 'Anticipate', 'Fact or Fiction', 'Dig Through Time', 'Treasure Cruise',
        'Bident of Thassa', 'Coastal Piracy', 'Reconnaissance Mission', 'Pull from Tomorrow', 'Blue Sun\'s Zenith',
        'Archmage Emeritus',
        // Spellslinger Payoffs & Finishers (12)
        'Murmuring Mystic', 'Docent of Perfection', 'Metallurgic Summonings', 'Shark Typhoon', 'Hullbreaker Horror',
        'Snapcaster Mage', 'Wavebreak Hippocamp', 'Deekah, Fractal Theorist', 'Octavia, Living Thesis', 'Coat of Arms',
        'Favorable Winds', 'Gravitational Shift',
        // Counterspells & Bounce (19)
        'Counterspell', 'Arcane Denial', 'Negate', 'Swan Song', 'An Offer You Can\'t Refuse',
        'Dispel', 'Dissipate', 'Rewind', 'Unwind', 'Cryptic Command',
        'Sublime Epiphany', 'Mystic Confluence', 'Cyclonic Rift', 'Aetherize', 'Evacuation',
        'Pongify', 'Rapid Hybridization', 'Reality Shift', 'Unsummon',
        // Nonbasic Lands (4)
        'Mystic Sanctuary', 'Reliquary Tower', 'Castle Vantress', 'Myriad Landscape',
      ],
      [['Island', 32]]
    ),
  },
  {
    id: 'superfriends',
    name: 'Superfriends & Walkers',
    category: 'engines',
    commander: 'Carth the Lion',
    colorIdentity: ['B', 'G'],
    targetBracket: 3,
    description: 'Golgari Planeswalker engine leveraging Carth loyalty boosts, proliferate, and board wipes.',
    main: buildMain(
      [
        // Ramp & Mana (13)
        'Sol Ring', 'Arcane Signet', 'Golgari Signet', 'Talisman of Resilience', 'Rampant Growth',
        'Farseek', 'Cultivate', 'Kodama\'s Reach', 'Nature\'s Lore', 'Three Visits',
        'Llanowar Elves', 'Elvish Mystic', 'Birds of Paradise',
        // Planeswalkers (18)
        'Garruk, Cursed Huntsman', 'Garruk, Primal Hunter', 'Garruk Wildspeaker', 'Vraska, Golgari Queen', 'Vraska, Relic Seeker',
        'Vraska the Unseen', 'Liliana, Dreadhorde General', 'Liliana, Death\'s Majesty', 'Liliana of the Veil', 'Nissa, Who Shakes the World',
        'Nissa, Vital Force', 'Vivien Reid', 'Vivien, Monsters\' Advocate', 'Ob Nixilis Reignited', 'Sorin Markov',
        'Professor Onyx', 'Freyalise, Llanowar\'s Fury', 'Wrenn and Seven',
        // Proliferate, Support & Value (16)
        'Evolution Sage', 'Contagion Clasp', 'Contagion Engine', 'Karn\'s Bastion', 'Vorinclex, Monstrous Raider',
        'Doubling Season', 'The Chain Veil', 'Oath of Nissa', 'Rings of Brighthearth', 'Cankerbloom',
        'Bloated Contaminator', 'Thirsting Roots', 'Unnatural Restoration', 'Eternal Witness', 'Phyrexian Arena',
        'Read the Bones',
        // Removal & Board Wipes (15)
        'Assassin\'s Trophy', 'Abrupt Decay', 'Beast Within', 'Putrefy', 'Go for the Throat',
        'Feed the Swarm', 'Hero\'s Downfall', 'Vraska\'s Contempt', 'Damnation', 'Toxic Deluge',
        'Languish', 'Crux of Fate', 'In Garruk\'s Wake', 'Deadly Tempest', 'Heroic Intervention',
        // Nonbasic Lands (7)
        'Command Tower', 'Overgrown Tomb', 'Woodland Cemetery', 'Llanowar Wastes', 'Undergrowth Stadium',
        'Golgari Rot Farm', 'Interplanar Beacon',
      ],
      [['Swamp', 15], ['Forest', 15]]
    ),
  },
  {
    id: 'big_mana',
    name: 'Big Mana & Stompy',
    category: 'engines',
    commander: 'Goreclaw, Terror of Qal Sisma',
    colorIdentity: ['G'],
    targetBracket: 3,
    description: 'Mono-Green hyper-ramp into discounted colossal creatures, Eldrazi titans, and Overrun wins.',
    main: buildMain(
      [
        // Ramp & Mana Acceleration (19)
        'Sol Ring', 'Arcane Signet', 'Llanowar Elves', 'Elvish Mystic', 'Fyndhorn Elves',
        'Birds of Paradise', 'Sakura-Tribe Elder', 'Rampant Growth', 'Cultivate', 'Kodama\'s Reach',
        'Nature\'s Lore', 'Three Visits', 'Skyshroud Claim', 'Explosive Vegetation', 'Selvala, Heart of the Wilds',
        'Karametra\'s Acolyte', 'Nyxbloom Ancient', 'Zendikar Resurgent', 'Emerald Medallion',
        // Huge Stompy Threats & Eldrazi (24)
        'Ghalta, Primal Hunger', 'Craterhoof Behemoth', 'End-Raze Forerunners', 'Apex Devastator', 'Terastodon',
        'Woodfall Primus', 'Vorinclex, Voice of Hunger', 'Regal Force', 'Avenger of Zendikar', 'Steel Leaf Champion',
        'Surrak, the Hunt Caller', 'Nylea, God of the Hunt', 'Questing Beast', 'Elder Gargaroth', 'Old Gnawbone',
        'Zopandrel, Hunger Dominus', 'Giant Adephage', 'Kodama of the East Tree', 'Kozilek, Butcher of Truth', 'Ulamog, the Ceaseless Hunger',
        'Artisan of Kozilek', 'Bane of Bala Ged', 'Pathrazer of Ulamog', 'It That Betrays',
        // Draw & Trample Enablers (12)
        'Garruk\'s Uprising', 'Elemental Bond', 'Guardian Project', 'Beast Whisperer', 'The Great Henge',
        'Return of the Wildspeaker', 'Rishkar\'s Expertise', 'Harmonize', 'Soul\'s Majesty', 'Overwhelming Stampede',
        'Lightning Greaves', 'Swiftfoot Boots',
        // Interaction & Protection (9)
        'Beast Within', 'Krosan Grip', 'Nature\'s Claim', 'Reclamation Sage', 'Heroic Intervention',
        'Veil of Summer', 'Ram Through', 'Bite Down', 'Ezuri\'s Predation',
        // Nonbasic Lands (5)
        'Nykthos, Shrine to Nyx', 'Castle Garenbrig', 'Mosswort Bridge', 'Rogue\'s Passage', 'Myriad Landscape',
      ],
      [['Forest', 30]]
    ),
  },

  // =========================================================================
  // 4. GRAVEYARD & SACRIFICE (4)
  // =========================================================================
  {
    id: 'aristocrats',
    name: 'Aristocrats & Sacrifice',
    category: 'graveyard',
    commander: 'Teysa Karlov',
    colorIdentity: ['W', 'B'],
    targetBracket: 3,
    description: 'Orzhov sacrifice value engine doubling death triggers from fodder, sac outlets, and drainers.',
    main: buildMain(
      [
        // Ramp & Mana (10)
        'Sol Ring', 'Arcane Signet', 'Orzhov Signet', 'Talisman of Hierarchy', 'Mind Stone',
        'Fellwar Stone', 'Thought Vessel', 'Wayfarer\'s Bauble', 'Smothering Tithe', 'Pitiless Plunderer',
        // Drain Payoffs (11)
        'Blood Artist', 'Zulaport Cutthroat', 'Cruel Celebrant', 'Bastion of Remembrance', 'Vindictive Vampire',
        'Falkenrath Noble', 'Corpse Knight', 'Syr Konrad, the Grim', 'Elas il-Kor, Sadistic Pilgrim', 'Mirkwood Bats',
        'Bontu\'s Monument',
        // Sacrifice Outlets (10)
        'Viscera Seer', 'Carrion Feeder', 'Woe Strider', 'Yahenni, Undying Partisan', 'Ashnod\'s Altar',
        'Phyrexian Altar', 'Altar of Dementia', 'Spawning Pit', 'Yawgmoth, Thran Physician', 'Bartolomé del Presidio',
        // Fodder, Token Makers & Recursion (21)
        'Doomed Traveler', 'Hunted Witness', 'Ministrant of Obligation', 'Orzhov Enforcer', 'Reassembling Skeleton',
        'Nether Traitor', 'Bloodghast', 'Bitterblossom', 'Dreadhorde Invasion', 'Ophiomancer',
        'Elenda, the Dusk Rose', 'Krav, the Unredeemed', 'Solemn Simulacrum', 'Sun Titan', 'Karmic Guide',
        'Reveillark', 'Luminous Broodmoth', 'Skullclamp', 'Midnight Reaper', 'Grim Haruspex',
        'Dark Prophecy',
        // Draw & Interaction (12)
        'Village Rites', 'Deadly Dispute', 'Plumb the Forbidden', 'Swords to Plowshares', 'Path to Exile',
        'Anguished Unmaking', 'Despark', 'Generous Gift', 'Go for the Throat', 'Feed the Swarm',
        'Wrath of God', 'Bontu\'s Last Reckoning',
        // Nonbasic Lands (6)
        'Command Tower', 'Godless Shrine', 'Isolated Chapel', 'Caves of Koilos', 'Vault of Champions',
        'High Market',
      ],
      [['Swamp', 15], ['Plains', 14]]
    ),
  },
  {
    id: 'reanimator',
    name: 'Reanimator & Graveyard',
    category: 'graveyard',
    commander: 'Meren of Clan Nel Toth',
    colorIdentity: ['B', 'G'],
    targetBracket: 3,
    description: 'Golgari graveyard recursion looping Sakura-Tribe Elder and cheating massive creatures into play.',
    main: buildMain(
      [
        // Ramp & Mana (13)
        'Sol Ring', 'Arcane Signet', 'Golgari Signet', 'Talisman of Resilience', 'Sakura-Tribe Elder',
        'Llanowar Elves', 'Elvish Mystic', 'Birds of Paradise', 'Rampant Growth', 'Cultivate',
        'Kodama\'s Reach', 'Wood Elves', 'Solemn Simulacrum',
        // Graveyard Fillers & Tutors (12)
        'Entomb', 'Buried Alive', 'Satyr Wayfinder', 'Stitcher\'s Supplier', 'Grisly Salvage',
        'Mulch', 'Winding Way', 'Nyx Weaver', 'Skull Prophet', 'Golgari Grave-Troll',
        'Stinkweed Imp', 'Jarad\'s Orders',
        // Reanimation Spells & Engines (10)
        'Reanimate', 'Animate Dead', 'Necromancy', 'Victimize', 'Dread Return',
        'Living Death', 'Phyrexian Delver', 'Sheoldred, Whispering One', 'Journey to Eternity', 'Eternal Witness',
        // Sac Outlets & Big Payoffs (18)
        'Viscera Seer', 'Spore Frog', 'Plaguecrafter', 'Fleshbag Marauder', 'Merciless Executioner',
        'Shriekmaw', 'Ravenous Chupacabra', 'Reclamation Sage', 'Acidic Slime', 'Gray Merchant of Asphodel',
        'Kokusho, the Evening Star', 'Avenger of Zendikar', 'Hornet Queen', 'Massacre Wurm', 'Terastodon',
        'Rune-Scarred Demon', 'Archon of Cruelty', 'Grave Titan',
        // Draw & Interaction (10)
        'Skullclamp', 'Midnight Reaper', 'Grim Haruspex', 'Assassin\'s Trophy', 'Beast Within',
        'Putrefy', 'Go for the Throat', 'Feed the Swarm', 'Toxic Deluge', 'Lightning Greaves',
        // Nonbasic Lands (6)
        'Command Tower', 'Overgrown Tomb', 'Woodland Cemetery', 'Llanowar Wastes', 'Undergrowth Stadium',
        'High Market',
      ],
      [['Swamp', 16], ['Forest', 14]]
    ),
  },
  {
    id: 'mill',
    name: 'Mill & Library Destruction',
    category: 'graveyard',
    commander: 'Phenax, God of Deception',
    colorIdentity: ['U', 'B'],
    targetBracket: 3,
    description: 'Dimir mill deck turning huge-toughness blockers and mill spells into rapid library depletion.',
    main: buildMain(
      [
        // Ramp & Mana (11)
        'Sol Ring', 'Arcane Signet', 'Dimir Signet', 'Talisman of Dominance', 'Mind Stone',
        'Fellwar Stone', 'Thought Vessel', 'Commander\'s Sphere', 'Wayfarer\'s Bauble', 'Dark Ritual',
        'Cabal Coffers',
        // High-Toughness Mill Engines & Untappers (17)
        'Consuming Aberration', 'Nighthowler', 'Bonehoard', 'Wight of Precinct Six', 'Mortivore',
        'Tree of Perdition', 'Wall of Frost', 'Charix, the Raging Isle', 'Eater of the Dead', 'King Macar, the Gold-Cursed' ? 'Hover Barrier' : 'Hover Barrier',
        'Ruin Crab', 'Hedron Crab', 'Maddening Imp' ? 'Sire of Stagnation' : 'Sire of Stagnation', 'Syr Konrad, the Grim', 'Zellix, Sanity Flayer',
        'Intruder Alarm', 'Thousand-Year Elixir',
        // Direct Mill Spells & Payoffs (18)
        'Maddening Cacophony', 'Traumatize', 'Tasha\'s Hideous Laughter', 'Mind Grind', 'Mind Funeral',
        'Glimpse the Unthinkable', 'Fractured Sanity', 'Fraying Sanity', 'Mesmeric Orb', 'Altar of the Brood',
        'Mindcrank', 'Drown in the Loch', 'Psychic Corrosion', 'Sphinx\'s Tutelage', 'Court of Cunning',
        'Bruvac the Grandiloquent', 'Fleet Swallower', 'Jace, Memory Adept',
        // Card Draw & Interaction (16)
        'Visions of Beyond', 'Into the Story', 'Rhystic Study', 'Fact or Fiction', 'Brainstorm',
        'Ponder', 'Counterspell', 'Arcane Denial', 'Negate', 'Swan Song',
        'Go for the Throat', 'Feed the Swarm', 'Cyclonic Rift', 'Damnation', 'Aetherize',
        'Swiftfoot Boots',
        // Nonbasic Lands (7)
        'Command Tower', 'Watery Grave', 'Drowned Catacomb', 'Underground River', 'Morphic Pool',
        'Nephalia Drownyard', 'Reliquary Tower',
      ],
      [['Island', 16], ['Swamp', 14]]
    ),
  },
  {
    id: 'zombies',
    name: 'Zombies & Tribal Recursion',
    category: 'graveyard',
    commander: 'Wilhelt, the Rotcleaver',
    colorIdentity: ['U', 'B'],
    targetBracket: 3,
    description: 'Dimir Zombie tribal combining lords, recursion, decayed tokens, and life-drain finishers.',
    main: buildMain(
      [
        // Ramp & Mana (10)
        'Sol Ring', 'Arcane Signet', 'Dimir Signet', 'Talisman of Dominance', 'Mind Stone',
        'Fellwar Stone', 'Thought Vessel', 'Herald\'s Horn', 'Bontu\'s Monument', 'Dark Ritual',
        // Zombie Lords & Synergy Core (28)
        'Death Baron', 'Lord of the Accursed', 'Lord of the Undead', 'Cemetery Reaper', 'Undead Warchief',
        'Diregraf Captain', 'Diregraf Colossus', 'Gisa and Geralf', 'The Scarab God', 'Mikaeus, the Unhallowed',
        'Gravecrawler', 'Cryptbreaker', 'Relentless Dead', 'Champion of the Perished', 'Carrion Feeder',
        'Midnight Reaper', 'Undead Augur', 'Plague Belcher', 'Vengeful Dead', 'Headless Rider',
        'Cleaver Skaab', 'Hordewing Skaab', 'Noxious Ghoul', 'Fleshbag Marauder', 'Gray Merchant of Asphodel',
        'Grave Titan', 'Jadar, Ghoulcaller of Nephalia', 'Lazotep Reaver',
        // Engines, Recursion & Token Makers (13)
        'Rooftop Storm', 'Endless Ranks of the Dead', 'Necroduality', 'Zombie Apocalypse', 'Living Death',
        'Army of the Damned', 'Dreadhorde Invasion', 'Phyrexian Altar', 'Ashnod\'s Altar', 'Skullclamp',
        'Patriarch\'s Bidding', 'Victimize', 'Reanimate',
        // Interaction (12)
        'Counterspell', 'Arcane Denial', 'Negate', 'Feed the Swarm', 'Go for the Throat',
        'Tragic Slip', 'Deadly Dispute', 'Village Rites', 'Cyclonic Rift', 'Toxic Deluge',
        'Crippling Fear', 'Lightning Greaves',
        // Nonbasic Lands (6)
        'Command Tower', 'Watery Grave', 'Drowned Catacomb', 'Underground River', 'Morphic Pool',
        'Unholy Grotto',
      ],
      [['Swamp', 18], ['Island', 12]]
    ),
  },

  // =========================================================================
  // 5. CONTROL, STAX & COMBO (4)
  // =========================================================================
  {
    id: 'control',
    name: 'Azorius Control & Wipes',
    category: 'control_combo',
    commander: 'Grand Arbiter Augustin IV',
    colorIdentity: ['W', 'U'],
    targetBracket: 3,
    description: 'Classic UW hard control packing counterspells, sweepers, card draw, and resilient finishers.',
    main: buildMain(
      [
        // Ramp & Mana (11)
        'Sol Ring', 'Arcane Signet', 'Azorius Signet', 'Talisman of Progress', 'Mind Stone',
        'Fellwar Stone', 'Thought Vessel', 'Commander\'s Sphere', 'Smothering Tithe', 'Wayfarer\'s Bauble',
        'Midnight Clock',
        // Counterspells (13)
        'Counterspell', 'Arcane Denial', 'Negate', 'Dovin\'s Veto', 'Swan Song',
        'An Offer You Can\'t Refuse', 'Render Silent', 'Absorb', 'Disallow', 'Cryptic Command',
        'Mystic Confluence', 'Force of Negation', 'Disdainful Stroke',
        // Spot Removal & Board Wipes (15)
        'Swords to Plowshares', 'Path to Exile', 'Generous Gift', 'Pongify', 'Rapid Hybridization',
        'Reality Shift', 'Wrath of God', 'Supreme Verdict', 'Day of Judgment', 'Farewell',
        'Austere Command', 'Cyclonic Rift', 'Aetherize', 'Evacuation', 'Terminus',
        // Card Advantage & Control Engines (14)
        'Rhystic Study', 'Mystic Remora', 'Sphinx\'s Revelation', 'Blue Sun\'s Zenith', 'Pull from Tomorrow',
        'Fact or Fiction', 'Dig Through Time', 'Brainstorm', 'Ponder', 'Preordain',
        'Ghostly Prison', 'Propaganda', 'Teferi, Hero of Dominaria', 'Narset, Parter of Veils',
        // Finishers & Protection (9)
        'Approach of the Second Sun', 'Dream Trawler', 'Consecrated Sphinx', 'Sun Titan', 'Hullbreaker Horror',
        'Nezahal, Primal Tide', 'Elspeth, Sun\'s Champion', 'Lightning Greaves', 'Swiftfoot Boots',
        // Nonbasic Lands (7)
        'Command Tower', 'Hallowed Fountain', 'Glacial Fortress', 'Adarkar Wastes', 'Sea of Clouds',
        'Reliquary Tower', 'Castle Ardenvale',
      ],
      [['Island', 16], ['Plains', 14]]
    ),
  },
  {
    id: 'stax',
    name: 'Stax & Hatebears',
    category: 'control_combo',
    commander: 'Thalia, Guardian of Thraben',
    colorIdentity: ['W'],
    targetBracket: 3,
    description: 'Mono-White tax pieces, rule-setting hatebears, and aggressive anthem-boosted beatdown.',
    main: buildMain(
      [
        // Ramp & Catch-Up Mana (11)
        'Sol Ring', 'Arcane Signet', 'Mind Stone', 'Thought Vessel', 'Pearl Medallion',
        'Smothering Tithe', 'Land Tax', 'Knight of the White Orchid', 'Loyal Warhound', 'Archaeomancer\'s Map',
        'Weathered Wayfarer',
        // Hatebears & Tax Pieces (24)
        'Thalia, Heretic Cathar', 'Archon of Emeria', 'Aven Mindcensor', 'Drannith Magistrate', 'Esper Sentinel',
        'Grand Abolisher', 'Hushbringer', 'Leonin Arbiter', 'Reidane, God of the Worthy', 'Spirit of the Labyrinth',
        'Vryn Wingmare', 'Glowrider', 'Containment Priest', 'Elesh Norn, Grand Cenobite', 'Linvala, Keeper of Silence',
        'Hokori, Dust Drinker', 'Rule of Law', 'Deafening Silence', 'Aura of Silence', 'Ghostly Prison',
        'Stony Silence', 'Rest in Peace', 'Blind Obedience', 'Authority of the Consuls',
        // Aggro Support, Anthems & Threats (17)
        'Adeline, Resplendent Cathar', 'Brimaz, King of Oreskos', 'Hero of Bladehold', 'Sun Titan', 'Serra Ascendant',
        'Baneslayer Angel', 'Lyra Dawnbringer', 'Giver of Runes', 'Mother of Runes', 'Selfless Spirit',
        'Benalish Marshal', 'Marshal\'s Anthem', 'Honor of the Pure', 'Luminarch Ascension', 'Oketra\'s Monument',
        'Lightning Greaves', 'Swiftfoot Boots',
        // Interaction & Draw (11)
        'Swords to Plowshares', 'Path to Exile', 'Generous Gift', 'Skyclave Apparition', 'Loran of the Third Path',
        'Wrath of God', 'Austere Command', 'Teferi\'s Protection', 'Flawless Maneuver', 'Welcoming Vampire',
        'Mentor of the Meek',
        // Nonbasic Lands (4)
        'Nykthos, Shrine to Nyx', 'Emeria, the Sky Ruin', 'Castle Ardenvale', 'Myriad Landscape',
      ],
      [['Plains', 32]]
    ),
  },
  {
    id: 'lifegain',
    name: 'Lifegain & Life Drain',
    category: 'control_combo',
    commander: 'Liesa, Shroud of Dusk',
    colorIdentity: ['W', 'B'],
    targetBracket: 3,
    description: 'Orzhov lifegain cushion that taxes spellcasting and converts life totals into lethal drain.',
    main: buildMain(
      [
        // Ramp & Mana (10)
        'Sol Ring', 'Arcane Signet', 'Orzhov Signet', 'Talisman of Hierarchy', 'Mind Stone',
        'Fellwar Stone', 'Thought Vessel', 'Commander\'s Sphere', 'Smothering Tithe', 'Wayfarer\'s Bauble',
        // Lifegain Engines (18)
        'Soul Warden', 'Soul\'s Attendant', 'Auriok Champion', 'Daxos, Blessed by the Sun', 'Suture Priest',
        'Authority of the Consuls', 'Blind Obedience', 'Kambal, Consul of Allocation', 'Serra Ascendant', 'Speaker of the Heavens',
        'Vampire Nighthawk', 'Nighthawk Scavenger', 'Gifted Aetherborn', 'Crested Sunmare', 'Heliod, Sun-Crowned',
        'Archangel of Thune', 'Karlov of the Ghost Council', 'Drogskol Reaver' ? 'Alhammarret\'s Archive' : 'Alhammarret\'s Archive',
        // Drain Payoffs & Wincons (17)
        'Vito, Thorn of the Dusk Rose', 'Sanguine Bond', 'Exquisite Blood', 'Marauding Blight-Priest', 'Cliffhaven Vampire',
        'Dina, Soul Steeper' ? 'Vizkopa Guildmage' : 'Vizkopa Guildmage', 'Aetherflux Reservoir', 'Bolas\'s Citadel', 'Felidar Sovereign', 'Test of Endurance',
        'Gray Merchant of Asphodel', 'Kokusho, the Evening Star', 'Exsanguinate', 'Debt to the Deathless', 'Blood Tribute',
        'K\'rrik, Son of Yawgmoth', 'Bontu\'s Monument',
        // Draw & Interaction (18)
        'Well of Lost Dreams', 'Dawn of Hope', 'Phyrexian Arena', 'Read the Bones', 'Sign in Blood',
        'Night\'s Whisper', 'Bolas\'s Citadel' ? 'Ambition\'s Cost' : 'Ambition\'s Cost', 'Swords to Plowshares', 'Path to Exile', 'Anguished Unmaking',
        'Despark', 'Generous Gift', 'Go for the Throat', 'Feed the Swarm', 'Wrath of God',
        'Toxic Deluge', 'Fumigate', 'Lightning Greaves',
        // Nonbasic Lands (6)
        'Command Tower', 'Godless Shrine', 'Isolated Chapel', 'Caves of Koilos', 'Vault of Champions',
        'Reliquary Tower',
      ],
      [['Plains', 15], ['Swamp', 15]]
    ),
  },
  {
    id: 'combo',
    name: 'Combo & Draw Engine',
    category: 'control_combo',
    commander: 'Niv-Mizzet, Parun',
    colorIdentity: ['U', 'R'],
    targetBracket: 3,
    description: 'Izzet draw-damage combo engine assembling Curiosity/Ophidian Eye loops backed by counters.',
    main: buildMain(
      [
        // Ramp & Rituals (13)
        'Sol Ring', 'Arcane Signet', 'Izzet Signet', 'Talisman of Creativity', 'Mind Stone',
        'Fellwar Stone', 'Thought Vessel', 'Commander\'s Sphere', 'Chromatic Lantern', 'Goblin Electromancer',
        'Baral, Chief of Compliance', 'Jeska\'s Will', 'Seething Song',
        // Combo Pieces & Engines (13)
        'Curiosity', 'Ophidian Eye', 'Tandem Lookout', 'Niv-Mizzet, the Firemind', 'The Locust God',
        'Psychosis Crawler', 'Glint-Horn Buccaneer', 'Body of Knowledge', 'Harmonic Prodigy', 'Veyran, Voice of Duality',
        'Archmage Emeritus', 'Storm-Kiln Artist', 'Birgi, God of Storytelling',
        // Wheels, Cantrips & Card Draw (21)
        'Brainstorm', 'Ponder', 'Preordain', 'Opt', 'Consider',
        'Faithless Looting', 'Frantic Search', 'Windfall', 'Wheel of Misfortune', 'Reforge the Soul',
        'Echo of Eons', 'Time Reversal', 'Stroke of Genius', 'Fact or Fiction', 'Dig Through Time',
        'Treasure Cruise', 'Pull from Tomorrow', 'Blue Sun\'s Zenith', 'Rhystic Study', 'Mystic Remora',
        'Whirlpool Warrior',
        // Counterspells, Removal & Protection (16)
        'Counterspell', 'Arcane Denial', 'Negate', 'Swan Song', 'An Offer You Can\'t Refuse',
        'Dispel', 'Pact of Negation', 'Izzet Charm', 'Chaos Warp', 'Lightning Bolt',
        'Abrade', 'Pongify', 'Rapid Hybridization', 'Cyclonic Rift', 'Blasphemous Act',
        'Lightning Greaves',
        // Nonbasic Lands (7)
        'Command Tower', 'Steam Vents', 'Sulfur Falls', 'Shivan Reef', 'Training Center',
        'Izzet Boilerworks', 'Reliquary Tower',
      ],
      [['Island', 16], ['Mountain', 13]]
    ),
  },
];

let cachedCardDict = null;

export function loadGauntletCardDict() {
  if (cachedCardDict) return cachedCardDict;
  if (!fs.existsSync(CARDS_FILE)) {
    throw new Error('Gauntlet card dictionary (server/gauntletCards.json) is missing.');
  }
  cachedCardDict = JSON.parse(fs.readFileSync(CARDS_FILE, 'utf8'));
  return cachedCardDict;
}

export function getGauntletArchetypeSummaries() {
  return GAUNTLET_DECKS.map((d) => ({
    id: d.id,
    name: d.name,
    category: d.category,
    commander: d.commander,
    colorIdentity: d.colorIdentity,
    targetBracket: d.targetBracket,
    description: d.description,
  }));
}

export function buildGauntletEngineDeck(archetypeId) {
  const def = GAUNTLET_DECKS.find((d) => d.id === archetypeId);
  if (!def) throw new Error(`Unknown gauntlet archetype: ${archetypeId}`);
  const dict = loadGauntletCardDict();
  const cmdCard = dict[def.commander];
  if (!cmdCard) throw new Error(`Missing card data for commander: ${def.commander}`);
  const mainCards = [];
  for (const entry of def.main) {
    const sc = dict[entry.name];
    if (!sc) throw new Error(`Missing card data for gauntlet card: ${entry.name}`);
    for (let i = 0; i < entry.count; i++) {
      mainCards.push(sc);
    }
  }
  return {
    id: def.id,
    name: `${def.name} (${def.commander})`,
    shortName: def.name,
    category: def.category,
    commander: def.commander,
    colorIdentity: def.colorIdentity,
    commandersData: [cmdCard],
    main: mainCards,
  };
}
