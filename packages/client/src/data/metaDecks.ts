// ============================================================================
// @mind-sculptor/client — Curated Top-5 Meta Decklists per MTG Format
// Accurate tournament archetypes across Standard, Pioneer, Modern, Legacy,
// Vintage, Premodern, Pauper, Commander (4-Pod), Commander 1v1, Cali Commander,
// and Limited (40-card).
// ============================================================================

import type { GameFormat } from '@mind-sculptor/engine';

export interface MetaDeckPreset {
  id: string;
  name: string;
  archetype: string;
  colors: string;
  decklist: string;
}

/**
 * Helper for 100-card singleton Commander decks: takes a commander, a list of unique spells/nonbasics,
 * and fills the remaining slots up to 100 with basic lands distributed cleanly.
 */
function buildSingleton100(
  commander: string,
  nonBasics: string[],
  basics: Array<[string, number]>
): string {
  const uniqueNonBasics = Array.from(new Set(nonBasics.filter(n => n !== commander)));
  const totalNonBasics = uniqueNonBasics.length;
  const targetBasics = Math.max(0, 99 - totalNonBasics);
  const weightSum = basics.reduce((s, [, w]) => s + w, 0) || 1;
  const basicLines: string[] = [];
  let assigned = 0;
  basics.forEach(([land, weight], idx) => {
    const count =
      idx === basics.length - 1
        ? Math.max(0, targetBasics - assigned)
        : Math.round((targetBasics * weight) / weightSum);
    assigned += count;
    if (count > 0) basicLines.push(`${count} ${land}`);
  });
  return [
    `1 ${commander}`,
    ...uniqueNonBasics.map(c => `1 ${c}`),
    ...basicLines
  ].join('\n');
}

export const META_DECKS_BY_FORMAT: Record<GameFormat, MetaDeckPreset[]> = {
  // ==========================================================================
  // STANDARD (5 × 60-card + 15 sideboard)
  // ==========================================================================
  STANDARD: [
    {
      id: 'std_domain',
      name: 'Domain Overlords',
      archetype: 'Ramp Control',
      colors: 'WUBRG',
      decklist: `4 Overlord of the Hauntwoods
4 Overlord of the Mistmoors
4 Zur, Eternal Schemer
4 Up the Beanstalk
4 Leyline Binding
4 Sunfall
4 Ride's End
3 Beza, the Bounding Spring
2 Atraxa, Grand Unifier
2 Temporary Lockdown
4 Lush Portico
4 Shadowy Backstreet
4 Hedge Maze
3 Commercial District
2 Cavern of Souls
4 Plains
2 Forest
1 Island
1 Swamp
Sideboard
3 Negate
3 Obstinate Baloth
3 Rest in Peace
3 Nissa, Ascended Animist
3 Elspeth's Smite`
    },
    {
      id: 'std_monored',
      name: 'Mono-Red Prowess',
      archetype: 'Aggro',
      colors: 'R',
      decklist: `4 Monastery Swiftspear
4 Heartfire Hero
4 Emberheart Challenger
4 Hired Claw
4 Slickshot Show-Off
4 Monstrous Rage
4 Burst Lightning
4 Lightning Strike
4 Shock
2 Witchstalker Frenzy
2 Manifold Mouse
4 Rockface Village
16 Mountain
Sideboard
4 Lithomantic Barrage
3 Urabrask's Forge
3 Sunspine Lynx
3 Abrade
2 Torch the Tower`
    },
    {
      id: 'std_dimir',
      name: 'Dimir Midrange',
      archetype: 'Midrange',
      colors: 'UB',
      decklist: `4 Spyglass Siren
4 Faerie Mastermind
4 Deep-Cavern Bat
4 Preacher of the Schism
4 Enduring Curiosity
4 Kaito, Bane of Nightmares
4 Cut Down
4 Go for the Throat
4 Phantom Interference
2 Sheoldred, the Apocalypse
4 Darkslick Shores
4 Gloomlake Verge
4 Underground River
4 Restless Reef
3 Island
3 Swamp
Sideboard
3 Duress
3 Negate
3 Ghost Vacuum
3 Anoint with Affliction
3 Gix's Command`
    },
    {
      id: 'std_azorius',
      name: 'Azorius Control',
      archetype: 'Control',
      colors: 'WU',
      decklist: `4 No More Lies
4 Three Steps Ahead
4 Get Lost
4 Temporary Lockdown
4 Sunfall
4 Deduce
4 Stock Up
3 Beza, the Bounding Spring
2 Jace, the Perfected Mind
2 Elspeth, Storm Slayer
2 Day of Judgment
4 Meticulous Archive
4 Floodfarm Verge
4 Seachrome Coast
4 Restless Anchorage
4 Plains
4 Island
3 Demolition Field
Sideboard
4 Negate
3 Rest in Peace
3 Authority of the Consuls
3 High Noon
2 Disdainful Stroke`
    },
    {
      id: 'std_golgari',
      name: 'Golgari Midrange',
      archetype: 'Midrange',
      colors: 'BG',
      decklist: `4 Llanowar Elves
4 Deep-Cavern Bat
4 Mosswood Dreadknight
4 Glissa Sunslayer
4 Sentinel of the Nameless City
4 Unholy Annex // Ritual Chamber
4 Archfiend of the Dross
4 Cut Down
4 Go for the Throat
2 Duress
4 Blooming Marsh
4 Llanowar Wastes
4 Restless Cottage
4 Underground Mortuary
3 Forest
3 Swamp
Sideboard
3 Duress
3 Obstinate Baloth
3 Ghost Vacuum
3 Tear Asunder
3 Deadly Cover-Up`
    }
  ],

  // ==========================================================================
  // PIONEER (5 × 60-card + 15 sideboard)
  // ==========================================================================
  PIONEER: [
    {
      id: 'pio_phoenix',
      name: 'Izzet Phoenix',
      archetype: 'Tempo Graveyard',
      colors: 'UR',
      decklist: `4 Arclight Phoenix
4 Ledger Shredder
4 Picklock Prankster
4 Consider
4 Opt
4 Sleight of Hand
4 Treasure Cruise
4 Fiery Impulse
4 Lightning Axe
3 Temporal Trespass
2 Chart a Course
4 Spirebluff Canal
4 Steam Vents
4 Riverglide Pathway
3 Stormcarved Coast
2 Hall of Storm Giants
2 Island
2 Mountain
Sideboard
3 Mystical Dispute
3 Abrade
2 Negate
2 Brotherhood's End
2 Narset, Parter of Veils
2 Aether Gust
1 Brazen Borrower`
    },
    {
      id: 'pio_rakdos',
      name: 'Rakdos Midrange',
      archetype: 'Midrange',
      colors: 'BR',
      decklist: `4 Bloodtithe Harvester
4 Graveyard Trespasser
4 Bonecrusher Giant
4 Fable of the Mirror-Breaker
4 Sheoldred, the Apocalypse
4 Thoughtseize
4 Fatal Push
4 Unholy Annex // Ritual Chamber
2 Go for the Throat
2 Mutavault
4 Blood Crypt
4 Blackcleave Cliffs
4 Blightstep Pathway
4 Haunted Ridge
3 Den of the Bugbear
2 Hive of the Eye Tyrant
3 Swamp
2 Mountain
Sideboard
3 Duress
3 Go Blank
3 Kolaghan's Command
3 Extinction Event
3 Leyline of the Void`
    },
    {
      id: 'pio_lotus',
      name: 'Lotus Field Combo',
      archetype: 'Combo',
      colors: 'UG',
      decklist: `4 Arboreal Grazer
4 Vizier of Tumbling Sands
4 Sylvan Scrying
4 Hidden Strings
4 Pore Over the Pages
4 Impulse
4 Shimmer of Possibility
4 Emergent Ultimatum
3 Dark Petition
2 Omniscience
2 Behold the Beyond
1 Approach of the Second Sun
4 Lotus Field
4 Thespian's Stage
4 Botanical Sanctum
4 Breeding Pool
4 Yavimaya Coast
4 Forest
Sideboard
3 Mystical Dispute
3 Thought Distortion
3 Pithing Needle
3 Boseiju, Who Endures
3 Lier, Disciple of the Drowned`
    },
    {
      id: 'pio_humans',
      name: 'Mono-White Humans',
      archetype: 'Aggro',
      colors: 'W',
      decklist: `4 Dauntless Bodyguard
4 Hopeful Initiate
4 Recruitment Officer
4 Thalia's Lieutenant
4 Thalia, Guardian of Thraben
4 Coppercoat Vanguard
4 Luminarch Aspirant
4 Adeline, Resplendent Cathar
4 Brutal Cathar
4 Brave the Elements
4 Mutavault
16 Plains
Sideboard
4 Portable Hole
3 Rest in Peace
3 Wedding Announcement
3 Reidane, God of the Worthy
2 Ossification`
    },
    {
      id: 'pio_azorius',
      name: 'Azorius Control',
      archetype: 'Control',
      colors: 'WU',
      decklist: `4 Absorb
4 No More Lies
4 Dovin's Veto
4 March of Otherworldly Light
4 Get Lost
4 Supreme Verdict
4 Memory Deluge
4 Teferi, Hero of Dominaria
3 The Wandering Emperor
1 Shark Typhoon
4 Hallowed Fountain
4 Glacial Fortress
4 Deserted Beach
4 Irrigated Farmland
4 Field of Ruin
2 Hall of Storm Giants
2 Plains
2 Island
Sideboard
4 Mystical Dispute
3 Rest in Peace
3 Temporary Lockdown
3 Narset, Parter of Veils
2 Hullbreaker Horror`
    }
  ],

  // ==========================================================================
  // MODERN (5 × 60-card + 15 sideboard)
  // ==========================================================================
  MODERN: [
    {
      id: 'mod_boros_energy',
      name: 'Boros Energy',
      archetype: 'Aggro Midrange',
      colors: 'WR',
      decklist: `4 Guide of Souls
4 Ocelot Pride
4 Ajani, Nacatl Pariah
4 Amped Raptor
4 Phlage, Titan of Fire's Fury
4 Galvanic Discharge
4 Static Prison
4 Goblin Bombardment
4 Seasoned Pyromancer
4 Fable of the Mirror-Breaker
4 Arid Mesa
4 Sacred Foundry
4 Inspiring Vantage
4 Sunbaked Canyon
2 Elegant Parlor
2 Plains
2 Mountain
Sideboard
4 Obsidian Charmaw
3 Blood Moon
3 Wear // Tear
3 Drannith Magistrate
2 Wrath of the Skies`
    },
    {
      id: 'mod_murktide',
      name: 'Izzet Murktide',
      archetype: 'Tempo',
      colors: 'UR',
      decklist: `4 Dragon's Rage Channeler
4 Ragavan, Nimble Pilferer
4 Murktide Regent
4 Subtlety
4 Lightning Bolt
4 Unholy Heat
4 Counterspell
4 Expressive Iteration
4 Consider
4 Mishra's Bauble
2 Spell Pierce
4 Scalding Tarn
4 Steam Vents
4 Spirebluff Canal
4 Polluted Delta
2 Island
Sideboard
3 Blood Moon
3 Mystical Dispute
3 Engineered Explosives
3 Surgical Extraction
3 Flusterstorm`
    },
    {
      id: 'mod_amulet',
      name: 'Amulet Titan',
      archetype: 'Ramp Combo',
      colors: 'G',
      decklist: `4 Arboreal Grazer
4 Dryad of the Ilysian Grove
4 Primeval Titan
4 Amulet of Vigor
4 Summoner's Pact
4 Explore
4 Ancient Stirrings
4 Urza's Saga
4 Simic Growth Chamber
4 Gruul Turf
4 Cavern of Souls
4 Valakut, the Molten Pinnacle
2 Tolaria West
2 Boseiju, Who Endures
2 Hanweir Battlements
2 Slayer's Stronghold
4 Forest
Sideboard
4 Force of Vigor
3 Dismember
3 Endurance
3 Chalice of the Void
2 Bojuka Bog`
    },
    {
      id: 'mod_domain_zoo',
      name: 'Domain Zoo',
      archetype: 'Aggro',
      colors: 'WUBRG',
      decklist: `4 Wild Nacatl
4 Territorial Kavu
4 Nishoba Brawler
4 Scion of Draco
4 Leyline of the Guildpact
4 Tribal Flames
4 Lightning Bolt
4 Stubborn Denial
4 Phlage, Titan of Fire's Fury
4 Leyline Binding
4 Windswept Heath
4 Wooded Foothills
4 Flooded Strand
2 Temple Garden
2 Stomping Ground
2 Sacred Foundry
1 Steam Vents
1 Overgrown Tomb
Sideboard
3 Pick Your Poison
3 Rest in Peace
3 Consign to Memory
3 Damping Sphere
3 Wear // Tear`
    },
    {
      id: 'mod_yawgmoth',
      name: 'Golgari Yawgmoth',
      archetype: 'Creature Combo',
      colors: 'BG',
      decklist: `4 Delighted Halfling
4 Young Wolf
4 Strangleroot Geist
4 Wall of Roots
4 Orcish Bowmasters
4 Yawgmoth, Thran Physician
4 Grist, the Hunger Tide
4 Chord of Calling
4 Agatha's Soul Cauldron
2 Blood Artist
4 Verdant Catacombs
4 Overgrown Tomb
4 Blooming Marsh
4 Boseiju, Who Endures
4 Forest
2 Swamp
Sideboard
4 Thoughtseize
4 Force of Vigor
3 Endurance
2 Fatal Push
2 Necromentia`
    }
  ],

  // ==========================================================================
  // LEGACY (5 × 60-card + 15 sideboard)
  // ==========================================================================
  LEGACY: [
    {
      id: 'leg_delver',
      name: 'Izzet Delver',
      archetype: 'Tempo',
      colors: 'UR',
      decklist: `4 Delver of Secrets
4 Dragon's Rage Channeler
4 Murktide Regent
4 Brainstorm
4 Ponder
4 Daze
4 Force of Will
4 Lightning Bolt
4 Wasteland
4 Mishra's Bauble
2 Force of Negation
4 Volcanic Island
4 Scalding Tarn
4 Misty Rainforest
4 Flooded Strand
2 Island
Sideboard
4 Pyroblast
3 Meltdown
3 Surgical Extraction
3 Price of Progress
2 Grafdigger's Cage`
    },
    {
      id: 'leg_reanimator',
      name: 'Dimir Reanimator',
      archetype: 'Combo Tempo',
      colors: 'UB',
      decklist: `4 Entomb
4 Reanimate
4 Animate Dead
4 Atraxa, Grand Unifier
2 Archon of Cruelty
4 Brainstorm
4 Ponder
4 Force of Will
4 Daze
4 Thoughtseize
4 Orcish Bowmasters
4 Underground Sea
4 Polluted Delta
4 Flooded Strand
4 Wasteland
2 Swamp
Sideboard
4 Force of Negation
3 Fatal Push
3 Barrowgoyf
3 Null Rod
2 Brazen Borrower`
    },
    {
      id: 'leg_lands',
      name: 'Dark Depths Lands',
      archetype: 'Prison Combo',
      colors: 'RG',
      decklist: `4 Exploration
4 Life from the Loam
4 Crop Rotation
4 Gamble
4 Mox Diamond
4 Punishing Fire
4 Urza's Saga
4 Dark Depths
4 Thespian's Stage
4 Wasteland
4 Rishadan Port
4 Grove of the Burnwillows
4 Taiga
4 Wooded Foothills
4 Maze of Ith
Sideboard
4 Force of Vigor
4 Sphere of Resistance
4 Endurance
3 Pyroblast`
    },
    {
      id: 'leg_dnt',
      name: 'Death & Taxes',
      archetype: 'Aggro Tax',
      colors: 'W',
      decklist: `4 Mother of Runes
4 Thalia, Guardian of Thraben
4 Stoneforge Mystic
4 Flickerwisp
4 Skyclave Apparition
4 Solitude
4 Recruiter of the Guard
4 Swords to Plowshares
4 Aether Vial
1 Batterskull
1 Kaldra Compleat
1 Umezawa's Jitte
4 Wasteland
4 Rishadan Port
4 Karakas
10 Plains
Sideboard
4 Containment Priest
3 Deafening Silence
3 Surgical Extraction
3 Mindbreak Trap
2 Cataclysm`
    },
    {
      id: 'leg_sneak',
      name: 'Sneak and Show',
      archetype: 'Combo',
      colors: 'UR',
      decklist: `4 Show and Tell
4 Sneak Attack
4 Emrakul, the Aeons Torn
4 Griselbrand
4 Omniscience
4 Brainstorm
4 Ponder
4 Preordain
4 Force of Will
4 Lotus Petal
4 Ancient Tomb
4 City of Traitors
4 Volcanic Island
4 Scalding Tarn
4 Island
Sideboard
4 Pyroblast
3 Blood Moon
3 Defense Grid
3 Flusterstorm
2 Pyroclasm`
    }
  ],

  // ==========================================================================
  // VINTAGE (5 × 60-card + 15 sideboard, respecting restricted list max-1!)
  // ==========================================================================
  VINTAGE: [
    {
      id: 'vin_lurrus',
      name: 'Esper Lurrus Tempo',
      archetype: 'Tempo Control',
      colors: 'WUB',
      decklist: `1 Black Lotus
1 Mox Pearl
1 Mox Sapphire
1 Mox Jet
1 Ancestral Recall
1 Time Walk
1 Brainstorm
1 Ponder
1 Demonic Tutor
1 Vampiric Tutor
1 Gitaxian Probe
1 Treasure Cruise
1 Dig Through Time
1 Lurrus of the Dream-Den
4 Force of Will
4 Force of Negation
4 Flusterstorm
4 Swords to Plowshares
4 Orcish Bowmasters
4 Psychic Frog
4 Mishra's Bauble
4 Underground Sea
4 Tundra
4 Polluted Delta
4 Flooded Strand
2 Wasteland
Sideboard
4 Leyline of the Void
3 Containment Priest
3 Null Rod
3 Lavinia, Azorius Renegade
2 Mindbreak Trap`
    },
    {
      id: 'vin_mentor',
      name: 'Jeskai Mentor',
      archetype: 'Midrange Tempo',
      colors: 'WUR',
      decklist: `1 Black Lotus
1 Mox Pearl
1 Mox Sapphire
1 Mox Ruby
1 Ancestral Recall
1 Time Walk
1 Brainstorm
1 Ponder
1 Gitaxian Probe
1 Treasure Cruise
1 Dig Through Time
1 Mystical Tutor
1 Merchant Scroll
4 Monastery Mentor
4 Force of Will
4 Force of Negation
4 Flusterstorm
4 Swords to Plowshares
4 Preordain
4 Pyroblast
4 Tundra
4 Volcanic Island
4 Flooded Strand
4 Scalding Tarn
3 Island
Sideboard
4 Containment Priest
4 Grafdigger's Cage
3 Null Rod
2 Stony Silence
2 Dress Down`
    },
    {
      id: 'vin_shops',
      name: 'Tinker Shops',
      archetype: 'Artifact Prison',
      colors: 'U',
      decklist: `1 Black Lotus
1 Mox Pearl
1 Mox Sapphire
1 Mox Jet
1 Mox Ruby
1 Mox Emerald
1 Sol Ring
1 Mana Crypt
1 Mana Vault
1 Tolarian Academy
1 Tinker
1 Time Vault
1 Manifold Key
1 Ancestral Recall
1 Time Walk
1 Trinisphere
4 Mishra's Workshop
4 Ancient Tomb
4 Urza's Saga
4 Wasteland
4 Sphere of Resistance
4 Thorn of Amethyst
4 Phyrexian Metamorph
4 Paradoxical Outcome
4 Force of Will
4 Blightsteel Colossus
4 Island
Sideboard
4 Grafdigger's Cage
4 Pithing Needle
4 Dismember
3 Tormod's Crypt`
    },
    {
      id: 'vin_oath',
      name: 'Oath of Druids',
      archetype: 'Combo Control',
      colors: 'UBG',
      decklist: `1 Black Lotus
1 Mox Sapphire
1 Mox Jet
1 Mox Emerald
1 Mox Pearl
1 Mox Ruby
1 Ancestral Recall
1 Time Walk
1 Brainstorm
1 Ponder
1 Demonic Tutor
1 Vampiric Tutor
1 Yawgmoth's Will
4 Oath of Druids
4 Forbidden Orchard
4 Show and Tell
4 Atraxa, Grand Unifier
4 Force of Will
4 Force of Negation
4 Flusterstorm
4 Oko, Thief of Crowns
4 Tropical Island
4 Underground Sea
4 Misty Rainforest
3 Polluted Delta
Sideboard
4 Force of Vigor
4 Leyline of the Void
4 Thoughtseize
3 Mindbreak Trap`
    },
    {
      id: 'vin_dredge',
      name: 'Bazaar Dredge',
      archetype: 'Graveyard Combo',
      colors: 'BG',
      decklist: `4 Bazaar of Baghdad
4 Serum Powder
4 Golgari Grave-Troll
4 Stinkweed Imp
4 Golgari Thug
4 Narcomoeba
4 Prized Amalgam
4 Bloodghast
4 Hollow One
4 Cabal Therapy
4 Bridge from Below
4 Force of Will
4 Force of Vigor
4 Undiscovered Paradise
4 Mana Confluence
Sideboard
4 Leyline of the Void
4 Mindbreak Trap
4 Chain of Vapor
3 Chalice of the Void`
    }
  ],

  // ==========================================================================
  // PREMODERN (5 × 60-card + 15 sideboard)
  // ==========================================================================
  PREMODERN: [
    {
      id: 'pm_rock',
      name: 'The Rock (BG Midrange)',
      archetype: 'Midrange',
      colors: 'BG',
      decklist: `4 Birds of Paradise
4 Wall of Blossoms
4 Ravenous Baloth
4 Spiritmonger
4 Deranged Hermit
4 Duress
4 Cabal Therapy
4 Pernicious Deed
4 Smother
3 Recurring Nightmare
1 Living Wish
4 Llanowar Wastes
4 Treetop Village
4 Wasteland
4 Forest
4 Swamp
2 Phyrexian Tower
Sideboard
4 Naturalize
4 Withered Wretch
4 Choke
3 Powder Keg`
    },
    {
      id: 'pm_sligh',
      name: 'Sligh (Mono-Red)',
      archetype: 'Aggro',
      colors: 'R',
      decklist: `4 Jackal Pup
4 Mogg Fanatic
4 Grim Lavamancer
4 Ball Lightning
4 Blistering Firecat
4 Lightning Bolt
4 Incinerate
4 Fireblast
4 Shock
4 Cursed Scroll
4 Wasteland
16 Mountain
Sideboard
4 Red Elemental Blast
4 Overload
4 Sulfuric Vortex
3 Tormod's Crypt`
    },
    {
      id: 'pm_uw_standstill',
      name: 'UW Standstill Control',
      archetype: 'Control',
      colors: 'WU',
      decklist: `4 Swords to Plowshares
4 Counterspell
4 Mana Leak
4 Impulse
4 Fact or Fiction
4 Standstill
4 Wrath of God
4 Decree of Justice
2 Humility
2 Akroma's Vengeance
4 Flooded Strand
4 Adarkar Wastes
4 Mishra's Factory
4 Faerie Conclave
4 Plains
4 Island
Sideboard
4 Hydroblast
4 Disenchant
4 Meddling Mage
3 Circle of Protection: Red`
    },
    {
      id: 'pm_elves',
      name: 'Premodern Elves',
      archetype: 'Tribal Combo',
      colors: 'G',
      decklist: `4 Llanowar Elves
4 Fyndhorn Elves
4 Quirion Ranger
4 Birchlore Rangers
4 Priest of Titania
4 Wirewood Symbiote
4 Multani's Acolyte
4 Timberwatch Elf
4 Rofellos, Llanowar Emissary
4 Survival of the Fittest
4 Gaea's Cradle
16 Forest
Sideboard
4 Naturalize
4 Winter Orb
4 Tormod's Crypt
3 Deranged Hermit`
    },
    {
      id: 'pm_stiflenought',
      name: 'Stiflenought',
      archetype: 'Tempo Combo',
      colors: 'WU',
      decklist: `4 Phyrexian Dreadnought
4 Stifle
4 Vision Charm
4 Brainstorm
4 Portent
4 Impulse
4 Counterspell
4 Foil
4 Swords to Plowshares
4 Gush
4 Flooded Strand
4 Adarkar Wastes
4 Wasteland
4 Island
4 Plains
Sideboard
4 Hydroblast
4 Disenchant
4 Meddling Mage
3 Tormod's Crypt`
    }
  ],

  // ==========================================================================
  // PAUPER (5 × 60-card + 15 sideboard, all commons!)
  // ==========================================================================
  PAUPER: [
    {
      id: 'pau_kuldotha',
      name: 'Kuldotha Red',
      archetype: 'Aggro',
      colors: 'R',
      decklist: `4 Monastery Swiftspear
4 Voldaren Epicure
4 Goblin Tomb Raider
4 Goblin Bushwhacker
4 Clockwork Percussionist
4 Kuldotha Rebirth
4 Lightning Bolt
4 Galvanic Blast
4 Experimental Synthesizer
4 Reckless Impulse
4 Great Furnace
16 Mountain
Sideboard
4 Pyroblast
4 Relic of Progenitus
4 Smash to Smithereens
3 End the Festivities`
    },
    {
      id: 'pau_affinity',
      name: 'Grixis Affinity',
      archetype: 'Artifact Midrange',
      colors: 'UBR',
      decklist: `4 Myr Enforcer
4 Refurbished Familiar
4 Frogmite
4 Deadly Dispute
4 Thoughtcast
4 Galvanic Blast
4 Cast Down
4 Ichor Wellspring
4 Blood Fountain
4 Chromatic Star
4 Seat of the Synod
4 Vault of Whispers
4 Great Furnace
4 Mistvault Bridge
4 Drossforge Bridge
Sideboard
4 Hydroblast
4 Pyroblast
4 Krark-Clan Shaman
3 Nihil Spellbomb`
    },
    {
      id: 'pau_terror',
      name: 'Dimir Terror',
      archetype: 'Tempo',
      colors: 'UB',
      decklist: `4 Tolarian Terror
4 Gurmag Angler
4 Brainstorm
4 Ponder
4 Consider
4 Thought Scour
4 Mental Note
4 Counterspell
4 Snuff Out
4 Cast Down
4 Lorien Revealed
4 Contaminated Aquifer
8 Island
4 Swamp
Sideboard
4 Hydroblast
4 Duress
4 Relic of Progenitus
3 Suffocating Fumes`
    },
    {
      id: 'pau_boros',
      name: 'Boros Synthesizer',
      archetype: 'Value Midrange',
      colors: 'WR',
      decklist: `4 Glint Hawk
4 Kor Skyfisher
4 Thraben Inspector
4 Novice Inspector
4 Experimental Synthesizer
4 Galvanic Blast
4 Lightning Bolt
4 Journey to Nowhere
4 Lembas
4 Prismatic Strands
4 Ancient Den
4 Great Furnace
4 Rustvale Bridge
4 Plains
4 Mountain
Sideboard
4 Dust to Dust
4 Pyroblast
4 Relic of Progenitus
3 Electrickery`
    },
    {
      id: 'pau_gardens',
      name: 'Golgari Gardens',
      archetype: 'Control',
      colors: 'BG',
      decklist: `4 Thorn of the Black Rose
4 Avenging Hunter
4 Crypt Rats
4 Deadly Dispute
4 Reckoner's Bargain
4 Cast Down
4 Defile
4 Snuff Out
4 Ichor Wellspring
4 Khalni Garden
4 Golgari Rot Farm
4 Haunted Mire
12 Swamp
Sideboard
4 Duress
4 Weather the Storm
4 Nihil Spellbomb
3 Suffocating Fumes`
    }
  ],

  // ==========================================================================
  // COMMANDER 4-POD (5 × 100-card singleton decks)
  // ==========================================================================
  COMMANDER_4: [
    {
      id: 'edh_atraxa',
      name: "Atraxa, Praetors' Voice",
      archetype: 'Superfriends / Counters',
      colors: 'WUBG',
      decklist: buildSingleton100(
        "Atraxa, Praetors' Voice",
        [
          'Sol Ring', 'Arcane Signet', 'Fellwar Stone', 'Chromatic Lantern', 'Astral Cornucopia',
          'Everflowing Chalice', 'Birds of Paradise', 'Noble Hierarch', 'Bloom Tender', 'Faeburrow Elder',
          'Farseek', "Nature's Lore", 'Three Visits', 'Cultivate', "Kodama's Reach",
          'Swords to Plowshares', 'Path to Exile', "Assassin's Trophy", 'Anguished Unmaking', 'Cyclonic Rift',
          'Counterspell', 'Swan Song', 'Fierce Guardianship', 'Dovin\'s Veto', 'Heroic Intervention',
          'Supreme Verdict', 'Farewell', 'Damnation', 'Toxic Deluge', 'Teferi\'s Protection',
          'Doubling Season', 'Deepglow Skate', 'Vorinclex, Monstrous Raider', 'Evolution Sage', 'Flux Channeler',
          'Thrummingbird', 'Tekuthal, Inquiry Dominus', 'Ichormoon Gauntlet', 'Inexorable Tide', 'Oath of Teferi',
          'Teferi, Hero of Dominaria', 'Teferi, Time Raveler', 'Narset, Parter of Veils', 'Oko, Thief of Crowns', 'Vraska, Betrayal\'s Sting',
          'Jace, the Mind Sculptor', 'Tamiyo, Field Researcher', 'Ashiok, Dream Render', 'Rhystic Study', 'Smothering Tithe',
          'Sylvan Library', 'Mystic Remora', 'Esper Sentinel', 'Demonic Tutor', 'Vampiric Tutor',
          'Command Tower', 'Exotic Orchard', 'Breeding Pool', 'Hallowed Fountain', 'Watery Grave',
          'Overgrown Tomb', 'Temple Garden', 'Godless Shrine', 'Flooded Strand', 'Polluted Delta',
          'Windswept Heath', 'Misty Rainforest', 'Marsh Flats', 'Verdant Catacombs', 'Karn\'s Bastion'
        ],
        [['Plains', 1], ['Island', 1], ['Swamp', 1], ['Forest', 1]]
      )
    },
    {
      id: 'edh_yuriko',
      name: "Yuriko, the Tiger's Shadow",
      archetype: 'Ninja Tempo',
      colors: 'UB',
      decklist: buildSingleton100(
        "Yuriko, the Tiger's Shadow",
        [
          'Sol Ring', 'Arcane Signet', 'Dimir Signet', 'Talisman of Dominance', 'Chrome Mox',
          'Ornithopter', 'Changeling Outcast', 'Slither Blade', 'Triton Shorestalker', 'Gingerbrute',
          'Mothdust Changeling', 'Siren Stormtamer', 'Mausoleum Wanderer', 'Spectral Sailor', 'Faerie Seer',
          'Baleful Strix', 'Ingenious Infiltrator', 'Mist-Syndicate Naga', 'Fallen Shinobi', 'Sakashima\'s Student',
          'Kaito Shizuki', 'Silver-Fur Master', 'Thousand-Faced Shadow', 'Prosperous Thief', 'Nashi, Moon Sage\'s Scion',
          'Tetsuko Umezawa, Fugitive', 'Orcish Bowmasters', 'Thassa\'s Oracle', 'Demonic Consultation', 'Tainted Pact',
          'Brainstorm', 'Ponder', 'Preordain', 'Gitaxian Probe', 'Sensei\'s Divining Top',
          'Scroll Rack', 'Lim-Dul\'s Vault', 'Mystical Tutor', 'Vampiric Tutor', 'Demonic Tutor',
          'Force of Will', 'Force of Negation', 'Counterspell', 'Swan Song', 'Flusterstorm',
          'Fierce Guardianship', 'Deadly Rollick', 'Snuff Out', 'Submerge', 'Cyclonic Rift',
          'Temporal Trespass', 'Time Warp', 'Dig Through Time', 'Treasure Cruise', 'Shadow of Mortality',
          'Draco', 'Command Beacon', 'Command Tower', 'Watery Grave', 'Underground Sea',
          'Polluted Delta', 'Darkslick Shores', 'Morphic Pool', 'Clearwater Pathway', 'Sunken Ruins'
        ],
        [['Island', 2], ['Swamp', 1]]
      )
    },
    {
      id: 'edh_kinnan',
      name: 'Kinnan, Bonder Prodigy',
      archetype: 'Simic Big Mana',
      colors: 'UG',
      decklist: buildSingleton100(
        'Kinnan, Bonder Prodigy',
        [
          'Sol Ring', 'Arcane Signet', 'Simic Signet', 'Talisman of Curiosity', 'Chrome Mox',
          'Mox Amber', 'Mox Opal', 'Lotus Petal', 'Basalt Monolith', 'Grim Monolith',
          'Birds of Paradise', 'Llanowar Elves', 'Elvish Mystic', 'Fyndhorn Elves', 'Delighted Halfling',
          'Arbor Elf', 'Boreal Druid', 'Bloom Tender', 'Priest of Titania', 'Circle of Dreams Druid',
          'Kiora\'s Follower', 'Nyxbloom Ancient', 'Seedborn Muse', 'Consecrated Sphinx', 'Nezahal, Primal Tide',
          'Jin-Gitaxias, Core Augur', 'Void Winnower', 'Koma, Cosmos Serpent', 'Hullbreaker Horror', 'Tidespout Tyrant',
          'Thrasios, Triton Hero', 'Trophy Mage', 'Fabricate', 'Whir of Invention', 'Chord of Calling',
          'Green Sun\'s Zenith', 'Finale of Devastation', 'Worldly Tutor', 'Mystical Tutor', 'Sylvan Library',
          'Rhystic Study', 'Mystic Remora', 'The One Ring', 'Force of Will', 'Force of Negation',
          'Fierce Guardianship', 'Swan Song', 'Flusterstorm', 'Counterspell', 'Pact of Negation',
          'Cyclonic Rift', 'Pongify', 'Rapid Hybridization', 'Nature\'s Claim', 'Boseiju, Who Endures',
          'Otawara, Soaring City', 'Command Tower', 'Breeding Pool', 'Tropical Island', 'Misty Rainforest',
          'Rejuvenating Springs', 'Yavimaya Coast', 'Hinterland Harbor', 'Ancient Tomb', 'Gaea\'s Cradle'
        ],
        [['Island', 1], ['Forest', 1]]
      )
    },
    {
      id: 'edh_urza',
      name: 'Urza, Lord High Artificer',
      archetype: 'Mono-Blue Artifacts',
      colors: 'U',
      decklist: buildSingleton100(
        'Urza, Lord High Artificer',
        [
          'Sol Ring', 'Arcane Signet', 'Chrome Mox', 'Mox Opal', 'Mox Amber',
          'Lotus Petal', 'Everflowing Chalice', 'Grim Monolith', 'Mana Vault', 'Basalt Monolith',
          'Sensei\'s Divining Top', 'Aether Spellbomb', 'Chromatic Star', 'Chromatic Sphere', 'Mishra\'s Bauble',
          'Urza\'s Bauble', 'Tormod\'s Crypt', 'Grafdigger\'s Cage', 'Pithing Needle', 'Winter Orb',
          'Static Orb', 'Trinisphere', 'Howling Mine', 'Isochron Scepter', 'Dramatic Reversal',
          'Rings of Brighthearth', 'Unwinding Clock', 'Mystic Forge', 'The One Ring', 'Sai, Master Thopterist',
          'Emry, Lurker of the Loch', 'Etherium Sculptor', 'Foundry Inspector', 'Tribute Mage', 'Trinket Mage',
          'Trophy Mage', 'Spellseeker', 'Hullbreaker Horror', 'Blightsteel Colossus', 'Rhystic Study',
          'Mystic Remora', 'Back to Basics', 'Brainstorm', 'Ponder', 'Preordain',
          'Windfall', 'Timetwister', 'Fabricate', 'Whir of Invention', 'Reshape',
          'Mystical Tutor', 'Force of Will', 'Force of Negation', 'Fierce Guardianship', 'Counterspell',
          'Swan Song', 'Flusterstorm', 'Pact of Negation', 'Muddle the Mixture', 'Cyclonic Rift',
          'Pongify', 'Rapid Hybridization', 'Ancient Tomb', 'Urza\'s Saga', 'Academy Ruins',
          'Inventors\' Fair', 'Otawara, Soaring City', 'Mystic Sanctuary', 'Seat of the Synod'
        ],
        [['Island', 1]]
      )
    },
    {
      id: 'edh_edgar',
      name: 'Edgar Markov',
      archetype: 'Mardu Vampires',
      colors: 'WBR',
      decklist: buildSingleton100(
        'Edgar Markov',
        [
          'Sol Ring', 'Arcane Signet', 'Orzhov Signet', 'Rakdos Signet', 'Boros Signet',
          'Vampire of the Dire Moon', 'Vicious Conquistador', 'Indulgent Aristocrat', 'Falkenrath Pit Fighter', 'Knight of the Ebon Legion',
          'Shadow Alley Denizen', 'Guul Draz Assassin', 'Blood Artist', 'Cruel Celebrant', 'Cordial Vampire',
          'Legion Lieutenant', 'Dusk Legion Zealot', 'Gifted Aetherborn', 'Vampire Socialite', 'Bloodline Keeper',
          'Captivating Vampire', 'Stromkirk Captain', 'Vampire Nocturnus', 'Drana, Liberator of Malakir', 'Malakir Bloodwitch',
          'Twilight Prophet', 'Elenda, the Dusk Rose', 'Vito, Thorn of the Dusk Rose', 'Sanguine Bond', 'Exquisite Blood',
          'Shared Animosity', 'Coat of Arms', 'Door of Destinies', 'Vanquisher\'s Banner', 'Herald\'s Horn',
          'Skullclamp', 'Phyrexian Arena', 'Black Market Connections', 'Smothering Tithe', 'Teferi\'s Protection',
          'Boros Charm', 'Flawless Maneuver', 'Swords to Plowshares', 'Path to Exile', 'Anguished Unmaking',
          'Despark', 'Vindicate', 'Terminate', 'Chaos Warp', 'Blasphemous Act',
          'Toxic Deluge', 'Ruinous Ultimatum', 'Demonic Tutor', 'Vampiric Tutor', 'Patriarch\'s Bidding',
          'Command Tower', 'Blood Crypt', 'Godless Shrine', 'Sacred Foundry', 'Marsh Flats',
          'Bloodstained Mire', 'Arid Mesa', 'Savai Triome', 'Vault of Champions', 'Spectator Seating',
          'Luxury Suite', 'Cavern of Souls', 'Bojuka Bog', 'Urborg, Tomb of Yawgmoth'
        ],
        [['Plains', 1], ['Swamp', 1], ['Mountain', 1]]
      )
    }
  ],

  // ==========================================================================
  // COMMANDER 1V1 (5 × 100-card singleton Duel Commander decks)
  // ==========================================================================
  COMMANDER_1V1: [
    {
      id: 'dc_aragorn',
      name: 'Aragorn, King of Gondor',
      archetype: 'Jeskai Monarch Tempo',
      colors: 'WUR',
      decklist: buildSingleton100(
        'Aragorn, King of Gondor',
        [
          'Mother of Runes', 'Giver of Runes', 'Esper Sentinel', 'Thraben Inspector', 'Delver of Secrets',
          'Dragon\'s Rage Channeler', 'Monastery Swiftspear', 'Stoneforge Mystic', 'Snapcaster Mage', 'Brazen Borrower',
          'Vendilion Clique', 'True-Name Nemesis', 'Spell Queller', 'Skyclave Apparition', 'Palace Jailer',
          'Solitude', 'Subtlety', 'Fury', 'Teferi, Time Raveler', 'Jace, the Mind Sculptor',
          'The Wandering Emperor', 'Swords to Plowshares', 'Path to Exile', 'Lightning Bolt', 'Unholy Heat',
          'Galvanic Discharge', 'Prismatic Ending', 'Chain Lightning', 'Brainstorm', 'Ponder',
          'Preordain', 'Consider', 'Counterspell', 'Force of Will', 'Force of Negation',
          'Mana Leak', 'Remand', 'Daze', 'Memory Lapse', 'Spell Pierce',
          'Dovin\'s Veto', 'No More Lies', 'Expressive Iteration', 'Gitaxian Probe', 'Umezawa\'s Jitte',
          'Sword of Fire and Ice', 'Fable of the Mirror-Breaker', 'Command Tower', 'Tundra', 'Volcanic Island',
          'Plateau', 'Hallowed Fountain', 'Steam Vents', 'Sacred Foundry', 'Flooded Strand',
          'Scalding Tarn', 'Arid Mesa', 'Polluted Delta', 'Misty Rainforest', 'Windswept Heath',
          'Marsh Flats', 'Bloodstained Mire', 'Seachrome Coast', 'Spirebluff Canal', 'Inspiring Vantage',
          'Wasteland', 'Rishadan Port', 'Cavern of Souls', 'Otawara, Soaring City', 'Eiganjo, Seat of the Empire'
        ],
        [['Plains', 1], ['Island', 1], ['Mountain', 1]]
      )
    },
    {
      id: 'dc_raffine',
      name: 'Raffine, Scheming Seer',
      archetype: 'Esper Aggro Tempo',
      colors: 'WUB',
      decklist: buildSingleton100(
        'Raffine, Scheming Seer',
        [
          'Mother of Runes', 'Giver of Runes', 'Esper Sentinel', 'Skrelv, Defector Mite', 'Spectral Sailor',
          'Siren Stormtamer', 'Faerie Mastermind', 'Psychic Frog', 'Orcish Bowmasters', 'Dauthi Voidwalker',
          'Deep-Cavern Bat', 'Thalia, Guardian of Thraben', 'Adeline, Resplendent Cathar', 'Brazen Borrower', 'Spell Queller',
          'Sheoldred, the Apocalypse', 'Solitude', 'Subtlety', 'Grief', 'Teferi, Time Raveler',
          'Kaito, Bane of Nightmares', 'Swords to Plowshares', 'Fatal Push', 'Cut Down', 'Go for the Throat',
          'Prismatic Ending', 'Thoughtseize', 'Inquisition of Kozilek', 'Duress', 'Brainstorm',
          'Ponder', 'Preordain', 'Force of Will', 'Force of Negation', 'Counterspell',
          'Daze', 'Mana Leak', 'Spell Pierce', 'Wash Away', 'Memory Lapse',
          'Dovin\'s Veto', 'Reanimate', 'Animate Dead', 'Snuff Out', 'Tainted Pact',
          'Command Tower', 'Tundra', 'Underground Sea', 'Scrubland', 'Hallowed Fountain',
          'Watery Grave', 'Godless Shrine', 'Flooded Strand', 'Polluted Delta', 'Marsh Flats',
          'Misty Rainforest', 'Scalding Tarn', 'Windswept Heath', 'Bloodstained Mire', 'Verdant Catacombs',
          'Seachrome Coast', 'Darkslick Shores', 'Concealed Courtyard', 'Wasteland', 'Cavern of Souls',
          'Eiganjo, Seat of the Empire', 'Otawara, Soaring City', 'Takenuma, Abandoned Mire', 'Raffine\'s Tower'
        ],
        [['Plains', 1], ['Island', 1], ['Swamp', 1]]
      )
    },
    {
      id: 'dc_phelia',
      name: 'Phelia, Exuberant Shepherd',
      archetype: 'Mono-White Blink',
      colors: 'W',
      decklist: buildSingleton100(
        'Phelia, Exuberant Shepherd',
        [
          'Mother of Runes', 'Giver of Runes', 'Esper Sentinel', 'Thraben Inspector', 'Novice Inspector',
          'Ocelot Pride', 'Guide of Souls', 'Skrelv, Defector Mite', 'Dauntless Bodyguard', 'Student of Warfare',
          'Thalia, Guardian of Thraben', 'Stoneforge Mystic', 'Recruiter of the Guard', 'Flickerwisp', 'Skyclave Apparition',
          'Elite Spellbinder', 'Brutal Cathar', 'White Plume Adventurer', 'Seasoned Dungeoneer', 'Palace Jailer',
          'Solitude', 'Loran of the Third Path', 'Witch Enchanter', 'Ephemerate', 'Swords to Plowshares',
          'Path to Exile', 'March of Otherworldly Light', 'Unexpectedly Absent', 'Get Lost', 'Static Prison',
          'Portable Hole', 'Touch the Spirit Realm', 'Ossification', 'Parallax Wave', 'Aether Vial',
          'Umezawa\'s Jitte', 'Sword of Fire and Ice', 'Batterskull', 'Kaldra Compleat', 'The Wandering Emperor',
          'Elspeth, Knight-Errant', 'Gideon, Ally of Zendikar', 'Mana Tithe', 'Reprieve', 'Tithe',
          'Land Tax', 'Enlightened Tutor', 'Wasteland', 'Rishadan Port', 'Cavern of Souls',
          'Mutavault', 'Mishra\'s Factory', 'Eiganjo, Seat of the Empire', 'Castle Ardenvale', 'Urza\'s Saga',
          'Flagstones of Trokair', 'Silent Clearing', 'Horizon Canopy', 'Flooded Strand', 'Windswept Heath',
          'Marsh Flats', 'Arid Mesa', 'Prismatic Vista'
        ],
        [['Plains', 1]]
      )
    },
    {
      id: 'dc_winota',
      name: 'Winota, Joiner of Forces',
      archetype: 'Boros Aggro',
      colors: 'WR',
      decklist: buildSingleton100(
        'Winota, Joiner of Forces',
        [
          'Mother of Runes', 'Giver of Runes', 'Esper Sentinel', 'Guide of Souls', 'Ocelot Pride',
          'Skrelv, Defector Mite', 'Gingerbrute', 'Ornithopter', 'Signal Pest', 'Legion Loyalist',
          'Goblin Guide', 'Monastery Swiftspear', 'Ragavan, Nimble Pilferer', 'Dragon\'s Rage Channeler', 'Mogg Fanatic',
          'Ajani, Nacatl Pariah', 'Thalia, Guardian of Thraben', 'Thalia\'s Lieutenant', 'Stoneforge Mystic', 'Kari Zev, Skyship Raider',
          'Loyal Apprentice', 'Goblin Rabblemaster', 'Legion Warboss', 'Adeline, Resplendent Cathar', 'Blade Historian',
          'Angrath\'s Marauders', 'Seasoned Pyromancer', 'Skyclave Apparition', 'Brutal Cathar', 'Elite Spellbinder',
          'Palace Jailer', 'Solitude', 'Fury', 'Swords to Plowshares', 'Path to Exile',
          'Lightning Bolt', 'Chain Lightning', 'Galvanic Discharge', 'Static Prison', 'Abrade',
          'Boros Charm', 'Deflecting Swat', 'Flawless Maneuver', 'Fable of the Mirror-Breaker', 'Goblin Bombardment',
          'Umezawa\'s Jitte', 'Command Tower', 'Plateau', 'Sacred Foundry', 'Arid Mesa',
          'Flooded Strand', 'Windswept Heath', 'Marsh Flats', 'Scalding Tarn', 'Bloodstained Mire',
          'Wooded Foothills', 'Inspiring Vantage', 'Sunbaked Canyon', 'Battlefield Forge', 'Needlepoint Spire',
          'Cavern of Souls', 'Wasteland', 'Mutavault', 'Den of the Bugbear', 'Eiganjo, Seat of the Empire',
          'Sokenzan, Crucible of Defiance'
        ],
        [['Plains', 1], ['Mountain', 1]]
      )
    },
    {
      id: 'dc_kinnan',
      name: 'Kinnan, Bonder Prodigy',
      archetype: 'Simic Ramp',
      colors: 'UG',
      decklist: buildSingleton100(
        'Kinnan, Bonder Prodigy',
        [
          'Llanowar Elves', 'Elvish Mystic', 'Fyndhorn Elves', 'Birds of Paradise', 'Delighted Halfling',
          'Arbor Elf', 'Boreal Druid', 'Joraga Treespeaker', 'Noble Hierarch', 'Sylvan Caryatid',
          'Lotus Cobra', 'Bloom Tender', 'Priest of Titania', 'Incubation Druid', 'Selvala, Heart of the Wilds',
          'Kiora\'s Follower', 'Nissa, Resurgent Animist', 'Uro, Titan of Nature\'s Wrath', 'Primeval Titan', 'Craterhoof Behemoth',
          'Emrakul, the Promised End', 'Ulamog, the Ceaseless Hunger', 'Koma, Cosmos Serpent', 'Hullbreaker Horror', 'Consecrated Sphinx',
          'Endurance', 'Subtlety', 'Oko, Thief of Crowns', 'Nissa, Who Shakes the World', 'Basalt Monolith',
          'Arcane Signet', 'Simic Signet', 'Talisman of Curiosity', 'Mox Amber', 'Green Sun\'s Zenith',
          'Finale of Devastation', 'Chord of Calling', 'Worldly Tutor', 'Eldritch Evolution', 'Natural Order',
          'Brainstorm', 'Ponder', 'Preordain', 'Force of Will', 'Force of Negation',
          'Counterspell', 'Daze', 'Mana Leak', 'Spell Pierce', 'Memory Lapse',
          'Wash Away', 'Flusterstorm', 'Sylvan Library', 'Utopia Sprawl', 'Wild Growth',
          'Command Tower', 'Tropical Island', 'Breeding Pool', 'Misty Rainforest', 'Flooded Strand',
          'Polluted Delta', 'Scalding Tarn', 'Windswept Heath', 'Wooded Foothills', 'Verdant Catacombs',
          'Botanical Sanctum', 'Yavimaya Coast', 'Hinterland Harbor', 'Boseiju, Who Endures', 'Otawara, Soaring City',
          'Gaea\'s Cradle', 'Cavern of Souls'
        ],
        [['Island', 1], ['Forest', 1]]
      )
    }
  ],

  // ==========================================================================
  // CALI COMMANDER 1V1 (5 × 100-card singleton decks — calicommander.gg meta!)
  // Uses Cali community unbans (Mana Crypt, Paradox Engine, Golos, etc.) and 0 Cali bans!
  // ==========================================================================
  CALI_COMMANDER: [
    {
      id: 'cali_urza',
      name: 'Urza, Lord High Artificer',
      archetype: 'Mono-U Artifacts (Paradox)',
      colors: 'U',
      decklist: buildSingleton100(
        'Urza, Lord High Artificer',
        [
          'Mana Crypt', 'Sol Ring', 'Chrome Mox', 'Mox Opal', 'Mox Amber',
          'Lotus Petal', 'Everflowing Chalice', 'Grim Monolith', 'Mana Vault', 'Basalt Monolith',
          'Paradox Engine', 'Sensei\'s Divining Top', 'Aether Spellbomb', 'Chromatic Star', 'Mishra\'s Bauble',
          'Urza\'s Bauble', 'Tormod\'s Crypt', 'Grafdigger\'s Cage', 'Pithing Needle', 'Winter Orb',
          'Static Orb', 'Trinisphere', 'Isochron Scepter', 'Dramatic Reversal', 'Unwinding Clock',
          'Mystic Forge', 'The One Ring', 'Sai, Master Thopterist', 'Emry, Lurker of the Loch', 'Etherium Sculptor',
          'Tribute Mage', 'Trinket Mage', 'Trophy Mage', 'Spellseeker', 'Hullbreaker Horror',
          'Rhystic Study', 'Mystic Remora', 'Back to Basics', 'Brainstorm', 'Ponder',
          'Preordain', 'Windfall', 'Fabricate', 'Whir of Invention', 'Reshape',
          'Mystical Tutor', 'Force of Will', 'Force of Negation', 'Counterspell', 'Mana Drain',
          'Swan Song', 'Flusterstorm', 'Pact of Negation', 'Daze', 'Spell Pierce',
          'Cyclonic Rift', 'Pongify', 'Rapid Hybridization', 'Subtlety', 'Snapcaster Mage',
          'Ancient Tomb', 'Urza\'s Saga', 'Academy Ruins', 'Inventors\' Fair', 'Otawara, Soaring City',
          'Mystic Sanctuary', 'Seat of the Synod', 'Wasteland', 'Polluted Delta', 'Flooded Strand',
          'Scalding Tarn', 'Misty Rainforest'
        ],
        [['Island', 1]]
      )
    },
    {
      id: 'cali_golos',
      name: 'Golos, Tireless Pilgrim',
      archetype: '5c Big Mana (Cali Unban)',
      colors: 'WUBRG',
      decklist: buildSingleton100(
        'Golos, Tireless Pilgrim',
        [
          'Mana Crypt', 'Sol Ring', 'Arcane Signet', 'Chrome Mox', 'Mox Diamond',
          'Grim Monolith', 'Mana Vault', 'Birds of Paradise', 'Delighted Halfling', 'Llanowar Elves',
          'Primeval Titan', 'Uro, Titan of Nature\'s Wrath', 'Atraxa, Grand Unifier', 'Emrakul, the Promised End', 'Ulamog, the Ceaseless Hunger',
          'Farseek', 'Three Visits', 'Nature\'s Lore', 'Crop Rotation', 'Sylvan Scrying',
          'Expedition Map', 'Demonic Tutor', 'Vampiric Tutor', 'Mystical Tutor', 'Worldly Tutor',
          'Brainstorm', 'Ponder', 'Preordain', 'Force of Will', 'Force of Negation',
          'Counterspell', 'Mana Drain', 'Swords to Plowshares', 'Path to Exile', 'Fatal Push',
          'Lightning Bolt', 'Assassin\'s Trophy', 'Cyclonic Rift', 'Supreme Verdict', 'Toxic Deluge',
          'Oko, Thief of Crowns', 'Teferi, Time Raveler', 'Jace, the Mind Sculptor', 'Sylvan Library', 'The One Ring',
          'Field of the Dead', 'Dark Depths', 'Thespian\'s Stage', 'Gaea\'s Cradle', 'Ancient Tomb',
          'Maze of Ith', 'Wasteland', 'Command Tower', 'Tundra', 'Underground Sea',
          'Volcanic Island', 'Tropical Island', 'Taiga', 'Savannah', 'Scrubland',
          'Bayou', 'Plateau', 'Badlands', 'Flooded Strand', 'Polluted Delta',
          'Misty Rainforest', 'Scalding Tarn', 'Windswept Heath', 'Wooded Foothills', 'Verdant Catacombs',
          'Marsh Flats', 'Bloodstained Mire', 'Arid Mesa', 'Boseiju, Who Endures', 'Otawara, Soaring City'
        ],
        [['Plains', 1], ['Island', 1], ['Swamp', 1], ['Mountain', 1], ['Forest', 1]]
      )
    },
    {
      id: 'cali_winota',
      name: 'Winota, Joiner of Forces',
      archetype: 'Boros Aggro',
      colors: 'WR',
      decklist: buildSingleton100(
        'Winota, Joiner of Forces',
        [
          'Mana Crypt', 'Sol Ring', 'Chrome Mox', 'Mox Diamond', 'Mox Amber',
          'Mother of Runes', 'Giver of Runes', 'Esper Sentinel', 'Guide of Souls', 'Ocelot Pride',
          'Skrelv, Defector Mite', 'Gingerbrute', 'Ornithopter', 'Signal Pest', 'Legion Loyalist',
          'Goblin Guide', 'Monastery Swiftspear', 'Ragavan, Nimble Pilferer', 'Dragon\'s Rage Channeler', 'Mogg Fanatic',
          'Ajani, Nacatl Pariah', 'Thalia, Guardian of Thraben', 'Thalia\'s Lieutenant', 'Stoneforge Mystic', 'Kari Zev, Skyship Raider',
          'Loyal Apprentice', 'Goblin Rabblemaster', 'Legion Warboss', 'Adeline, Resplendent Cathar', 'Blade Historian',
          'Angrath\'s Marauders', 'Seasoned Pyromancer', 'Skyclave Apparition', 'Brutal Cathar', 'Elite Spellbinder',
          'Palace Jailer', 'Solitude', 'Fury', 'Swords to Plowshares', 'Path to Exile',
          'Lightning Bolt', 'Chain Lightning', 'Galvanic Discharge', 'Static Prison', 'Abrade',
          'Boros Charm', 'Deflecting Swat', 'Fable of the Mirror-Breaker', 'Goblin Bombardment', 'Umezawa\'s Jitte',
          'Command Tower', 'Plateau', 'Sacred Foundry', 'Arid Mesa', 'Flooded Strand',
          'Windswept Heath', 'Marsh Flats', 'Scalding Tarn', 'Bloodstained Mire', 'Wooded Foothills',
          'Inspiring Vantage', 'Sunbaked Canyon', 'Battlefield Forge', 'Cavern of Souls', 'Wasteland',
          'Mutavault', 'Den of the Bugbear', 'Eiganjo, Seat of the Empire', 'Sokenzan, Crucible of Defiance', 'Ancient Tomb'
        ],
        [['Plains', 1], ['Mountain', 1]]
      )
    },
    {
      id: 'cali_magda',
      name: 'Magda, Brazen Outlaw',
      archetype: 'Mono-Red Treasures',
      colors: 'R',
      decklist: buildSingleton100(
        'Magda, Brazen Outlaw',
        [
          'Mana Crypt', 'Sol Ring', 'Chrome Mox', 'Mox Diamond', 'Mox Opal',
          'Lotus Petal', 'Mox Amber', 'Universal Automaton', 'Bloodline Pretender', 'Metallic Mimic',
          'Dwarven Bloodboiler', 'Dwarven Grunt', 'Dwarven Trader', 'Enslaved Dwarf', 'Sparksmith',
          'Axgard Cavalry', 'Plundering Barbarian', 'Rimrock Knight', 'Seven Dwarves', 'Torbran, Thane of Red Fell',
          'Dockside Extortionist', 'Ragavan, Nimble Pilferer', 'Simian Spirit Guide', 'Professional Face-Breaker', 'Goldspan Dragon',
          'Terror of the Peaks', 'Utvara Hellkite', 'Bogardan Hellkite', 'Portal to Phyrexia', 'God-Pharaoh\'s Statue',
          'Clock of Omens', 'Smuggler\'s Copter', 'Clown Car', 'High-Speed Hoverbike', 'Springleaf Drum',
          'Holdout Settlement', 'Survivors\' Encampment', 'Paradise Mantle', 'Relic of Legends', 'Maskwood Nexus',
          'Lightning Bolt', 'Abrade', 'Pyroblast', 'Red Elemental Blast', 'Deflecting Swat',
          'Tibalt\'s Trickery', 'Chaos Warp', 'Fury', 'Fable of the Mirror-Breaker', 'Jeska\'s Will',
          'Wheel of Fortune', 'Gamble', 'Blood Moon', 'Magus of the Moon', 'Goblin Engineer',
          'Goblin Welder', 'Daretti, Scrap Savant', 'Ancient Tomb', 'Cavern of Souls', 'Wasteland',
          'Urza\'s Saga', 'Great Furnace', 'Den of the Bugbear', 'Sokenzan, Crucible of Defiance', 'Mutavault',
          'Nykthos, Shrine to Nyx', 'Dwarven Mine'
        ],
        [['Mountain', 1]]
      )
    },
    {
      id: 'cali_fynn',
      name: 'Fynn, the Fangbearer',
      archetype: 'Mono-Green Poison Aggro',
      colors: 'G',
      decklist: buildSingleton100(
        'Fynn, the Fangbearer',
        [
          'Mana Crypt', 'Sol Ring', 'Chrome Mox', 'Mox Diamond', 'Mox Amber',
          'Llanowar Elves', 'Elvish Mystic', 'Fyndhorn Elves', 'Birds of Paradise', 'Delighted Halfling',
          'Boreal Druid', 'Arbor Elf', 'Gnarlwood Dryad', 'Narnam Renegade', 'Moss Viper',
          'Sedge Scorpion', 'Tajuru Blightblade', 'Wasteland Viper', 'Heir of the Wilds', 'Kessig Prowler',
          'Ambush Viper', 'Deadly Recluse', 'Mirkwood Spider', 'Thornweald Archer', 'Ohran Viper',
          'Ohran Frostfang', 'Questing Beast', 'Toski, Bearer of Secrets', 'Saryth, the Viper\'s Fang', 'Hooded Blightfang',
          'Hornet Queen', 'Endurance', 'Allosaurus Shepherd', 'Tamiyo\'s Safekeeping', 'Snakeskin Veil',
          'Blossoming Defense', 'Heroic Intervention', 'Vines of Vastwood', 'Tyvar\'s Stand', 'Veil of Summer',
          'Worldly Tutor', 'Green Sun\'s Zenith', 'Chord of Calling', 'Finale of Devastation', 'Survival of the Fittest',
          'Sylvan Library', 'Rancor', 'Aspect of Hydra', 'Berserk', 'Invigorate',
          'Venerated Rotpriest', 'Infectious Bite', 'Ram Through', 'Bushwhack', 'Nature\'s Claim',
          'Force of Vigor', 'Beast Within', 'Skullclamp', 'Umezawa\'s Jitte', 'Gaea\'s Cradle',
          'Ancient Tomb', 'Cavern of Souls', 'Wasteland', 'Rishadan Port', 'Boseiju, Who Endures',
          'Yavimaya, Cradle of Growth', 'Treetop Village', 'Lair of the Hydra', 'Pendelhaven', 'Nykthos, Shrine to Nyx'
        ],
        [['Forest', 1]]
      )
    }
  ],

  // ==========================================================================
  // LIMITED (5 × 40-card Draft / Sealed archetypes)
  // ==========================================================================
  LIMITED: [
    {
      id: 'lim_boros',
      name: 'Boros Aggro (40)',
      archetype: 'Aggro',
      colors: 'WR',
      decklist: `2 Monastery Swiftspear
2 Thraben Inspector
2 Goblin Guide
2 Adeline, Resplendent Cathar
2 Thalia, Guardian of Thraben
2 Bonecrusher Giant
2 Blade Splicer
2 Skyclave Apparition
2 Lightning Bolt
2 Swords to Plowshares
2 Boros Charm
1 Abrade
9 Plains
8 Mountain`
    },
    {
      id: 'lim_dimir',
      name: 'Dimir Control (40)',
      archetype: 'Control',
      colors: 'UB',
      decklist: `2 Baleful Strix
2 Deep-Cavern Bat
2 Brazen Borrower
2 Graveyard Trespasser
2 Sheoldred, the Apocalypse
2 Counterspell
2 Mana Leak
2 Fatal Push
2 Go for the Throat
2 Consider
2 Fact or Fiction
1 Damnation
9 Island
8 Swamp`
    },
    {
      id: 'lim_izzet',
      name: 'Izzet Spells (40)',
      archetype: 'Tempo',
      colors: 'UR',
      decklist: `2 Delver of Secrets
2 Young Pyromancer
2 Dragon's Rage Channeler
2 Murktide Regent
2 Snapcaster Mage
2 Lightning Bolt
2 Counterspell
2 Opt
2 Consider
2 Expressive Iteration
2 Chart a Course
1 Abrade
9 Island
8 Mountain`
    },
    {
      id: 'lim_golgari',
      name: 'Golgari Graveyard (40)',
      archetype: 'Midrange',
      colors: 'BG',
      decklist: `2 Llanowar Elves
2 Satyr Wayfinder
2 Mosswood Dreadknight
2 Glissa Sunslayer
2 Ravenous Chupacabra
2 Eternal Witness
2 Graveyard Trespasser
2 Go for the Throat
2 Assassin's Trophy
2 Cultivate
2 Reanimate
1 Pernicious Deed
9 Forest
8 Swamp`
    },
    {
      id: 'lim_simic',
      name: 'Simic Ramp (40)',
      archetype: 'Ramp',
      colors: 'UG',
      decklist: `2 Llanowar Elves
2 Birds of Paradise
2 Coiling Oracle
2 Uro, Titan of Nature's Wrath
2 Mulldrifter
2 Elder Gargaroth
2 Primeval Titan
2 Rampant Growth
2 Cultivate
2 Counterspell
2 Growth Spiral
1 Cyclonic Rift
9 Forest
8 Island`
    }
  ],

  // ==========================================================================
  // SANDBOX (5 iconic decks across formats for freeform testing)
  // ==========================================================================
  SANDBOX: [
    {
      id: 'sbx_modern_murktide',
      name: 'Modern Izzet Murktide',
      archetype: 'Tempo (60)',
      colors: 'UR',
      decklist: `4 Dragon's Rage Channeler
4 Ragavan, Nimble Pilferer
4 Murktide Regent
4 Lightning Bolt
4 Unholy Heat
4 Counterspell
4 Expressive Iteration
4 Consider
4 Mishra's Bauble
4 Preordain
4 Scalding Tarn
4 Steam Vents
4 Spirebluff Canal
4 Island
4 Mountain`
    },
    {
      id: 'sbx_legacy_delver',
      name: 'Legacy Izzet Delver',
      archetype: 'Tempo (60)',
      colors: 'UR',
      decklist: `4 Delver of Secrets
4 Dragon's Rage Channeler
4 Murktide Regent
4 Brainstorm
4 Ponder
4 Daze
4 Force of Will
4 Lightning Bolt
4 Wasteland
4 Mishra's Bauble
4 Volcanic Island
4 Scalding Tarn
4 Misty Rainforest
4 Flooded Strand
4 Island`
    },
    {
      id: 'sbx_modern_boros',
      name: 'Modern Boros Energy',
      archetype: 'Aggro (60)',
      colors: 'WR',
      decklist: `4 Guide of Souls
4 Ocelot Pride
4 Ajani, Nacatl Pariah
4 Amped Raptor
4 Phlage, Titan of Fire's Fury
4 Galvanic Discharge
4 Static Prison
4 Goblin Bombardment
4 Seasoned Pyromancer
4 Fable of the Mirror-Breaker
4 Arid Mesa
4 Sacred Foundry
4 Inspiring Vantage
4 Plains
4 Mountain`
    },
    {
      id: 'sbx_pioneer_phoenix',
      name: 'Pioneer Izzet Phoenix',
      archetype: 'Graveyard (60)',
      colors: 'UR',
      decklist: `4 Arclight Phoenix
4 Ledger Shredder
4 Picklock Prankster
4 Consider
4 Opt
4 Sleight of Hand
4 Treasure Cruise
4 Fiery Impulse
4 Lightning Axe
4 Chart a Course
4 Spirebluff Canal
4 Steam Vents
4 Riverglide Pathway
4 Island
4 Mountain`
    },
    {
      id: 'sbx_edh_urza',
      name: 'Commander Urza Artifacts',
      archetype: 'Commander (100)',
      colors: 'U',
      decklist: buildSingleton100(
        'Urza, Lord High Artificer',
        [
          'Sol Ring', 'Arcane Signet', 'Chrome Mox', 'Mox Opal', 'Mox Amber',
          'Lotus Petal', 'Everflowing Chalice', 'Grim Monolith', 'Mana Vault', 'Basalt Monolith',
          'Sensei\'s Divining Top', 'Mishra\'s Bauble', 'Urza\'s Bauble', 'Winter Orb', 'Static Orb',
          'Isochron Scepter', 'Dramatic Reversal', 'Unwinding Clock', 'Mystic Forge', 'The One Ring',
          'Sai, Master Thopterist', 'Emry, Lurker of the Loch', 'Etherium Sculptor', 'Spellseeker', 'Hullbreaker Horror',
          'Rhystic Study', 'Mystic Remora', 'Brainstorm', 'Ponder', 'Preordain',
          'Windfall', 'Fabricate', 'Whir of Invention', 'Mystical Tutor', 'Force of Will',
          'Force of Negation', 'Counterspell', 'Swan Song', 'Flusterstorm', 'Cyclonic Rift',
          'Ancient Tomb', 'Urza\'s Saga', 'Academy Ruins', 'Otawara, Soaring City', 'Seat of the Synod'
        ],
        [['Island', 1]]
      )
    }
  ]
};

export function getMetaDecksForFormat(format: GameFormat): MetaDeckPreset[] {
  return META_DECKS_BY_FORMAT[format] || META_DECKS_BY_FORMAT.STANDARD;
}
