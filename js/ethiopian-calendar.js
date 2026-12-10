/**
 * EthiopianCalendar - Ethiopian Orthodox Calendar, 30-Day Saint Commemorations,
 * Annual Feasts, and Fixed + Movable Liturgical Season Resolver.
 *
 * Zero-dependency ES module.
 */

export const ETHIOPIAN_MONTHS = [
  { number: 1, am: 'መስከረም', en: 'Meskerem' },
  { number: 2, am: 'ጥቅምት', en: 'Tikimt' },
  { number: 3, am: 'ኅዳር', en: 'Hidar' },
  { number: 4, am: 'ታኅሣሥ', en: 'Tahsas' },
  { number: 5, am: 'ጥር', en: 'Tir' },
  { number: 6, am: 'የካቲት', en: 'Yekatit' },
  { number: 7, am: 'መጋቢት', en: 'Megabit' },
  { number: 8, am: 'ሚያዝያ', en: 'Miazia' },
  { number: 9, am: 'ግንቦት', en: 'Ginbot' },
  { number: 10, am: 'ሰኔ', en: 'Sene' },
  { number: 11, am: 'ሐምሌ', en: 'Hamle' },
  { number: 12, am: 'ነሐሴ', en: 'Nehase' },
  { number: 13, am: 'ጳጉሜን', en: 'Pagumen' }
];

export const ETHIOPIAN_MONTHLY_COMMEMORATIONS = new Map([
  [1, [
    { am: 'ልደታ ማርያም', en: 'Lideta Maryam (Birth of St. Mary)', category: 'marian', keywords: ['ልደታ', 'lideta', 'ማርያም', 'maryam'] },
    { am: 'ነቢዩ ኤልያስ', en: 'Prophet Elijah (Kidus Elias)', category: 'saint', keywords: ['ኤልያስ', 'elias', 'elijah'] },
    { am: 'ቅዱስ ራጉኤል', en: 'St. Raguel the Archangel', category: 'angel', keywords: ['ራጉኤል', 'raguel'] },
    { am: 'ኢዮብ ጻድቅ', en: 'Righteous Job (Iyob Tsadik)', category: 'saint', keywords: ['ኢዮብ', 'eyob', 'iyob', 'job'] }
  ]],
  [2, [
    { am: 'ቅዱስ ታዴዎስ ሐዋርያ', en: 'St. Thaddaeus the Apostle', category: 'saint', keywords: ['ታዴዎስ', 'tadewos', 'thaddaeus'] },
    { am: 'አባ ጉባ', en: 'Abba Guba', category: 'saint', keywords: ['አባ ጉባ', 'abba guba', 'guba'] }
  ]],
  [3, [
    { am: 'በዓታ ማርያም', en: "Ba'eta Maryam (Presentation of St. Mary)", category: 'marian', keywords: ['በዓታ', 'በአታ', 'baeta', 'beata', 'ማርያም'] },
    { am: 'ቅዱስ ዜና ማርቆስ', en: 'St. Zena Markos', category: 'saint', keywords: ['ዜና ማርቆስ', 'zena markos'] },
    { am: 'ቅዱስ ፋኑኤል', en: 'St. Phanuel the Archangel', category: 'angel', keywords: ['ፋኑኤል', 'fanuel', 'phanuel'] }
  ]],
  [4, [
    { am: 'ቅዱስ ዮሐንስ ወልደ ነጐድጓድ', en: 'St. John the Apostle (Son of Thunder)', category: 'saint', keywords: ['ዮሐንስ', 'ወልደ ነጐድጓድ', 'ወልደ ነጎድጓድ', 'yohannes', 'john'] }
  ]],
  [5, [
    { am: 'አቡነ ገብረ መንፈስ ቅዱስ', en: 'Abune Gebre Menfes Kidus (Abo)', category: 'saint', keywords: ['ገብረ መንፈስ ቅዱስ', 'አቦ', 'gebre menfes kidus', 'abo'] },
    { am: 'ቅዱስ ጴጥሮስ ወጳውሎስ', en: 'Sts. Peter and Paul', category: 'saint', keywords: ['ጴጥሮስ', 'ጳውሎስ', 'petros', 'paulos', 'peter', 'paul'] }
  ]],
  [6, [
    { am: 'እመቤታችን ቁስቋም ማርያም', en: 'Our Lady of Qusquam', category: 'marian', keywords: ['ቁስቋም', 'qusquam', 'kosquam', 'ማርያም'] },
    { am: 'ቅድስት አርሴማ', en: 'St. Arsema', category: 'saint', keywords: ['አርሴማ', 'arsema'] }
  ]],
  [7, [
    { am: 'ቅድስት ሥላሴ', en: 'Holy Trinity (Kidist Selassie)', category: 'lord', keywords: ['ሥላሴ', 'ስላሴ', 'selassie', 'trinity'] }
  ]],
  [8, [
    { am: 'ቅዱስ ኪሮስ', en: 'St. Kiros (Cyrus)', category: 'saint', keywords: ['ኪሮስ', 'kiros', 'cyrus'] },
    { am: 'አባ ባኑዳ', en: 'Abba Banuda', category: 'saint', keywords: ['ባኑዳ', 'banuda'] },
    { am: 'አርባዕቱ እንስሳ', en: 'The Four Living Creatures', category: 'angel', keywords: ['አርባዕቱ እንስሳ', 'arbaetu ensesa'] }
  ]],
  [9, [
    { am: 'ቅዱስ ቶማስ', en: 'St. Thomas (of Marash)', category: 'saint', keywords: ['ቶማስ', 'tomas', 'thomas'] },
    { am: 'አቡነ እስትንፋሰ ክርስቶስ', en: 'Abune Estinfase Kristos', category: 'saint', keywords: ['እስትንፋሰ ክርስቶስ', 'estinfase kristos'] }
  ]],
  [10, [
    { am: 'ቅዱስ መስቀል', en: 'Holy Cross (Kidus Meskel)', category: 'feast', keywords: ['መስቀል', 'meskel', 'cross'] }
  ]],
  [11, [
    { am: 'ቅድስት ሐና እና ቅዱስ ኢያቄም', en: 'Sts. Hanna and Iyachem (Parents of St. Mary)', category: 'saint', keywords: ['ሐና', 'ሀና', 'ኢያቄም', 'hanna', 'iyachem', 'joachim'] },
    { am: 'ቅዱስ ፋሲለደስ', en: 'St. Fasilides', category: 'saint', keywords: ['ፋሲለደስ', 'ፋሲል', 'fasilides', 'fasil'] }
  ]],
  [12, [
    { am: 'ቅዱስ ሚካኤል', en: 'St. Michael the Archangel', category: 'angel', keywords: ['ሚካኤል', 'mikael', 'michael'] },
    { am: 'ቅዱስ ያሬድ', en: 'St. Yared', category: 'saint', keywords: ['ያሬድ', 'yared'] },
    { am: 'ቅዱስ ሳሙኤል ዘዋልድባ', en: 'St. Samuel of Waldba', category: 'saint', keywords: ['ሳሙኤል', 'ዋልድባ', 'samuel', 'waldba'] }
  ]],
  [13, [
    { am: 'እግዚአብሔር አብ', en: 'Igziabher Ab (God the Father)', category: 'lord', keywords: ['እግዚአብሔር አብ', 'igziabher ab'] },
    { am: 'ቅዱስ ሩፋኤል', en: 'St. Raphael the Archangel', category: 'angel', keywords: ['ሩፋኤል', 'rufael', 'raphael'] }
  ]],
  [14, [
    { am: 'አቡነ አረጋዊ', en: 'Abune Aregawi', category: 'saint', keywords: ['አረጋዊ', 'aregawi'] },
    { am: 'ቅዱስ ገብረ ክርስቶስ', en: 'St. Gebre Kristos', category: 'saint', keywords: ['ገብረ ክርስቶስ', 'gebre kristos'] }
  ]],
  [15, [
    { am: 'ቅዱስ ቂርቆስ እና ቅድስት ኢየሉጣ', en: 'St. Kirkos and St. Iyalota', category: 'saint', keywords: ['ቂርቆስ', 'ኢየሉጣ', 'kirkos', 'iyalota', 'cyricus'] }
  ]],
  [16, [
    { am: 'ቅድስት ኪዳነ ምሕረት', en: 'Kidane Mihret (Covenant of Mercy)', category: 'marian', keywords: ['ኪዳነ ምሕረት', 'ኪዳነ ምህረት', 'kidane mihret', 'kidane meheret'] }
  ]],
  [17, [
    { am: 'ቅዱስ እስጢፋኖስ', en: 'St. Stephen (Kidus Estifanos)', category: 'saint', keywords: ['እስጢፋኖስ', 'estifanos', 'stephen'] },
    { am: 'አባ ገሪማ', en: 'Abba Gerima', category: 'saint', keywords: ['ገሪማ', 'gerima'] }
  ]],
  [18, [
    { am: 'ቅዱስ ኤዎስጣቴዎስ', en: 'St. Ewostatewos', category: 'saint', keywords: ['ኤዎስጣቴዎስ', 'ewostatewos'] }
  ]],
  [19, [
    { am: 'ቅዱስ ገብርኤል', en: 'St. Gabriel the Archangel', category: 'angel', keywords: ['ገብርኤል', 'gebriel', 'gabriel'] }
  ]],
  [20, [
    { am: 'ሕንጸታ ለማርያም', en: "Hinstata (Building of St. Mary's Church)", category: 'marian', keywords: ['ሕንጸታ', 'ህንጸታ', 'hinstata', 'hnstata'] },
    { am: 'ቅዱስ ዳዊት', en: 'King David (Kidus Dawit)', category: 'saint', keywords: ['ዳዊት', 'dawit', 'david'] }
  ]],
  [21, [
    { am: 'እመቤታችን ቅድስት ድንግል ማርያም', en: 'Holy Virgin Mary (Kidist Dingil Maryam)', category: 'marian', keywords: ['ማርያም', 'ድንግል', 'እመቤታችን', 'maryam', 'dingil', 'mariam'] }
  ]],
  [22, [
    { am: 'ቅዱስ ኡራኤል', en: 'St. Uriel the Archangel', category: 'angel', keywords: ['ኡራኤል', 'urael', 'uriel'] },
    { am: 'ቅዱስ ደቅስዮስ', en: 'St. Deqsius', category: 'saint', keywords: ['ደቅስዮስ', 'deqsius', 'dexius'] }
  ]],
  [23, [
    { am: 'ቅዱስ ጊዮርጊስ', en: 'St. George (Kidus Giorgis)', category: 'saint', keywords: ['ጊዮርጊስ', 'giorgis', 'giyorgis', 'george'] }
  ]],
  [24, [
    { am: 'አቡነ ተክለ ሃይማኖት', en: 'Abune Tekle Haymanot', category: 'saint', keywords: ['ተክለ ሃይማኖት', 'ተክለሃይማኖት', 'tekle haymanot', 'teklehaimanot'] },
    { am: '፳፬ቱ ካህናተ ሰማይ', en: 'The 24 Heavenly Priests', category: 'angel', keywords: ['ካህናተ ሰማይ', '24', '፳፬', 'heavenly priests'] }
  ]],
  [25, [
    { am: 'ቅዱስ መርቆሬዎስ', en: 'St. Mercurius (Kidus Merkorios)', category: 'saint', keywords: ['መርቆሬዎስ', 'merkorios', 'mercurius'] }
  ]],
  [26, [
    { am: 'ቅዱስ ቶማስ ሐዋርያ', en: 'St. Thomas the Apostle', category: 'saint', keywords: ['ቶማስ', 'tomas', 'thomas'] },
    { am: 'አቡነ ሀብተ ማርያም', en: 'Abune Habte Maryam', category: 'saint', keywords: ['ሀብተ ማርያም', 'ሃብተ ማርያም', 'habte maryam'] },
    { am: 'ቅዱስ ዮሴፍ', en: 'St. Joseph (Kidus Yosef)', category: 'saint', keywords: ['ዮሴፍ', 'yosef', 'joseph'] }
  ]],
  [27, [
    { am: 'መድኃኔ ዓለም', en: 'Medhane Alem (Savior of the World)', category: 'lord', keywords: ['መድኃኔ ዓለም', 'መድሃኔአለም', 'medhane alem', 'medhanialem'] }
  ]],
  [28, [
    { am: 'አማኑኤል', en: 'Emmanuel (Kidus Amanuel)', category: 'lord', keywords: ['አማኑኤል', 'amanuel', 'emmanuel'] }
  ]],
  [29, [
    { am: 'በዓለ ወልድ', en: 'Bale Wold (Feast of God the Son)', category: 'lord', keywords: ['በዓለ ወልድ', 'በአለ ወልድ', 'bale wold'] },
    { am: 'ቅድስት አርሴማ', en: 'St. Arsema', category: 'saint', keywords: ['አርሴማ', 'arsema'] },
    { am: 'ቅዱስ ላሊበላ', en: 'St. Lalibela', category: 'saint', keywords: ['ላሊበላ', 'lalibela'] }
  ]],
  [30, [
    { am: 'ቅዱስ ማርቆስ ወንጌላዊ', en: 'St. Mark the Evangelist', category: 'saint', keywords: ['ማርቆስ', 'markos', 'mark'] },
    { am: 'ቅዱስ ዮሐንስ መጥምቅ', en: 'St. John the Baptist', category: 'saint', keywords: ['ዮሐንስ መጥምቅ', 'መጥምቀ መለኮት', 'yohannes', 'baptist'] }
  ]]
]);

export const ETHIOPIAN_ANNUAL_FEASTS = new Map([
  // Meskerem (1)
  ['1-1', [{ am: 'እንቁጣጣሽ • ቅዱስ ዮሐንስ', en: 'Enkutatash (Ethiopian New Year)', category: 'feast', keywords: ['እንቁጣጣሽ', 'አዲስ ዓመት', 'ዮሐንስ', 'enkutatash', 'new year'] }]],
  ['1-10', [{ am: 'ዓፄ መስቀል', en: 'Atse Meskel (Arrival of the True Cross)', category: 'feast', keywords: ['መስቀል', 'meskel', 'cross'] }]],
  ['1-17', [{ am: 'በዓለ መስቀል', en: 'Meskel (Finding of the True Cross)', category: 'feast', keywords: ['መስቀል', 'ደመራ', 'meskel', 'demera', 'cross'] }]],
  ['1-21', [{ am: 'ግሸን ደብረ ከርቤ ማርያም', en: 'Gishen Maryam Annual Feast', category: 'marian', keywords: ['ግሸን', 'ማርያም', 'gishen', 'maryam'] }]],

  // Tikimt (2)
  ['2-5', [{ am: 'አቡነ ገብረ መንፈስ ቅዱስ (ዓመታዊ)', en: 'Abune Gebre Menfes Kidus Annual Feast', category: 'saint', keywords: ['ገብረ መንፈስ ቅዱስ', 'አቦ', 'gebre menfes kidus', 'abo'] }]],
  ['2-14', [{ am: 'አቡነ አረጋዊ (ዓመታዊ)', en: 'Abune Aregawi Annual Feast', category: 'saint', keywords: ['አረጋዊ', 'ደብረ ዳሞ', 'aregawi'] }]],
  ['2-27', [{ am: 'መድኃኔ ዓለም (ዓመታዊ)', en: 'Medhane Alem Annual Feast', category: 'lord', keywords: ['መድኃኔ ዓለም', 'መድሃኔአለም', 'medhane alem'] }]],

  // Hidar (3)
  ['3-6', [{ am: 'ቁስቋም ማርያም (ዓመታዊ)', en: 'Qusquam Maryam Annual Feast', category: 'marian', keywords: ['ቁስቋም', 'ማርያም', 'qusquam'] }]],
  ['3-12', [{ am: 'ኅዳር ሚካኤል', en: 'Hidar Mikael (Annual Feast)', category: 'angel', keywords: ['ሚካኤል', 'ኅዳር ሚካኤል', 'mikael', 'michael'] }]],
  ['3-21', [{ am: 'ኅዳር ጽዮን ማርያም', en: 'Hidar Tsion (St. Mary of Zion)', category: 'marian', keywords: ['ጽዮን', 'ኅዳር ጽዮን', 'ማርያም', 'tsion', 'zion', 'maryam'] }]],
  ['3-24', [{ am: '፳፬ቱ ካህናተ ሰማይ', en: 'The 24 Heavenly Priests', category: 'angel', keywords: ['ካህናተ ሰማይ', '24', '፳፬'] }]],

  // Tahsas (4)
  ['4-3', [{ am: 'በዓታ ለማርያም', en: "Ba'eta Maryam (Presentation in the Temple)", category: 'marian', keywords: ['በዓታ', 'በአታ', 'ማርያም', 'baeta'] }]],
  ['4-19', [{ am: 'ታኅሣሥ (ቁልቢ) ገብርኤል', en: 'Kulubi / Tahsas Gebriel', category: 'angel', keywords: ['ገብርኤል', 'ቁልቢ', 'gebriel', 'gabriel', 'kulubi'] }]],
  ['4-22', [{ am: 'ብሥራተ ገብርኤል • ቅዱስ ደቅስዮስ', en: 'Annunciation to St. Mary / St. Deqsius', category: 'angel', keywords: ['ብሥራት', 'ገብርኤል', 'ደቅስዮስ', 'gebriel'] }]],
  ['4-29', [{ am: 'በዓለ ልደት (ገና)', en: 'Genna / Ledet (Ethiopian Christmas)', category: 'lord', keywords: ['ልደት', 'ገና', 'ቤተልሔም', 'genna', 'ledet', 'christmas'] }]],

  // Tir (5)
  ['5-4', [{ am: 'ቅዱስ ዮሐንስ ወልደ ነጐድጓድ', en: 'St. John the Evangelist Annual Feast', category: 'saint', keywords: ['ዮሐንስ', 'ወልደ ነጐድጓድ', 'yohannes', 'john'] }]],
  ['5-10', [{ am: 'ከተራ (ዋዜማ ጥምቀት)', en: 'Ketera (Eve of Timkat)', category: 'lord', keywords: ['ከተራ', 'ጥምቀት', 'ketera', 'timkat'] }]],
  ['5-11', [{ am: 'በዓለ ጥምቀት', en: 'Timkat (Epiphany)', category: 'lord', keywords: ['ጥምቀት', 'ዮርዳኖስ', 'timkat', 'epiphany'] }]],
  ['5-12', [{ am: 'ቃና ዘገሊላ', en: 'Kana Zegelila (Wedding at Cana)', category: 'lord', keywords: ['ቃና ዘገሊላ', 'kana'] }]],
  ['5-15', [{ am: 'ቅዱስ ቂርቆስ (ዓመታዊ)', en: 'Tir Kirkos Annual Feast', category: 'saint', keywords: ['ቂርቆስ', 'ኢየሉጣ', 'kirkos'] }]],
  ['5-21', [{ am: 'አስተርእዮ ማርያም', en: "Aster'eyo Maryam", category: 'marian', keywords: ['አስተርእዮ', 'ማርያም', 'astereyo'] }]],
  ['5-22', [{ am: 'ጥር ኡራኤል', en: 'Tir Urael Annual Feast', category: 'angel', keywords: ['ኡራኤል', 'urael', 'uriel'] }]],

  // Yekatit (6)
  ['6-16', [{ am: 'የካቲት ኪዳነ ምሕረት', en: 'Yekatit Kidane Mihret Annual Feast', category: 'marian', keywords: ['ኪዳነ ምሕረት', 'ኪዳነ ምህረት', 'kidane mihret'] }]],

  // Megabit (7)
  ['7-10', [{ am: 'መጋቢት መስቀል', en: 'Megabit Meskel', category: 'feast', keywords: ['መስቀል', 'meskel'] }]],
  ['7-27', [{ am: 'መጋቢት መድኃኔ ዓለም', en: 'Megabit Medhane Alem', category: 'lord', keywords: ['መድኃኔ ዓለም', 'medhane alem'] }]],
  ['7-29', [{ am: 'በዓለ ጽንሰት • በዓለ ወልድ', en: 'Feast of the Conception / Bale Wold', category: 'lord', keywords: ['ጽንሰት', 'በዓለ ወልድ', 'bale wold'] }]],

  // Miazia (8)
  ['8-23', [{ am: 'ሚያዝያ ጊዮርጊስ', en: 'Miazia Giorgis (St. George Annual Feast)', category: 'saint', keywords: ['ጊዮርጊስ', 'ልዳ', 'giorgis', 'george'] }]],
  ['8-30', [{ am: 'ቅዱስ ማርቆስ ወንጌላዊ', en: 'St. Mark the Evangelist', category: 'saint', keywords: ['ማርቆስ', 'markos', 'mark'] }]],

  // Ginbot (9)
  ['9-1', [{ am: 'ግንቦት ልደታ ማርያም', en: 'Ginbot Lideta (Nativity of St. Mary)', category: 'marian', keywords: ['ልደታ', 'ማርያም', 'lideta'] }]],
  ['9-11', [{ am: 'ቅዱስ ያሬድ (ዓመታዊ)', en: 'St. Yared Annual Feast', category: 'saint', keywords: ['ያሬድ', 'ዜማ', 'yared'] }]],
  ['9-12', [{ am: 'ፍልሰተ ዓፅሙ ለአቡነ ተክለ ሃይማኖት', en: 'Translation of Abune Tekle Haymanot', category: 'saint', keywords: ['ተክለ ሃይማኖት', 'tekle haymanot'] }]],
  ['9-21', [{ am: 'ደብረ ምጥማቅ ማርያም', en: 'Debre Mitmaq Maryam', category: 'marian', keywords: ['ደብረ ምጥማቅ', 'ማርያም', 'debre mitmaq'] }]],

  // Sene (10)
  ['10-12', [{ am: 'ሰኔ ሚካኤል', en: 'Sene Mikael Annual Feast', category: 'angel', keywords: ['ሚካኤል', 'ሰኔ ሚካኤል', 'mikael', 'michael'] }]],
  ['10-21', [{ am: 'ሕንጸተ ቤተ ክርስቲያን ለማርያም', en: "Consecration of St. Mary's Church", category: 'marian', keywords: ['ሕንጸታ', 'ማርያም', 'hinstata'] }]],
  ['10-30', [{ am: 'ልደቱ ለቅዱስ ዮሐንስ መጥምቅ', en: 'Nativity of St. John the Baptist', category: 'saint', keywords: ['ዮሐንስ መጥምቅ', 'yohannes'] }]],

  // Hamle (11)
  ['11-5', [{ am: 'ሐምሌ ጴጥሮስ ወጳውሎስ', en: 'Sts. Peter and Paul Annual Feast', category: 'saint', keywords: ['ጴጥሮስ', 'ጳውሎስ', 'petros', 'paulos'] }]],
  ['11-7', [{ am: 'ሐምሌ ሥላሴ', en: 'Hamle Selassie (Holy Trinity Annual Feast)', category: 'lord', keywords: ['ሥላሴ', 'ስላሴ', 'selassie', 'trinity'] }]],
  ['11-19', [{ am: 'ሐምሌ ገብርኤል', en: 'Hamle Gebriel Annual Feast', category: 'angel', keywords: ['ገብርኤል', 'gebriel', 'gabriel'] }]],
  ['11-22', [{ am: 'ሐምሌ ኡራኤል', en: 'Hamle Urael Annual Feast', category: 'angel', keywords: ['ኡራኤል', 'urael', 'uriel'] }]],

  // Nehase (12)
  ['12-13', [{ am: 'ደብረ ታቦር (ቡሄ)', en: 'Debre Tabor / Buhe (Transfiguration)', category: 'lord', keywords: ['ደብረ ታቦር', 'ቡሄ', 'debre tabor', 'buhe'] }]],
  ['12-16', [{ am: 'ፍልሰታ ለማርያም (ኪዳነ ምሕረት)', en: 'Filseta / Assumption of St. Mary', category: 'marian', keywords: ['ፍልሰታ', 'ኪዳነ ምሕረት', 'ማርያም', 'filseta', 'kidane mihret'] }]],
  ['12-24', [{ am: 'ነሐሴ ተክለ ሃይማኖት', en: 'Nehase Tekle Haymanot Annual Feast', category: 'saint', keywords: ['ተክለ ሃይማኖት', 'tekle haymanot'] }]],

  // Pagumen (13)
  ['13-3', [{ am: 'ጳጉሜን ሩፋኤል', en: 'Pagumen Rufael (St. Raphael Annual Feast)', category: 'angel', keywords: ['ሩፋኤል', 'ጳጉሜን', 'rufael', 'raphael'] }]]
]);

const ETHIOPIAN_EPOCH_JDN = 1723856; // Meskerem 1, 0001 E.C. (in JDN)

export class EthiopianCalendar {
  static gregorianToJdn(year, month, day) {
    const a = Math.floor((14 - month) / 12);
    const y = year + 4800 - a;
    const m = month + 12 * a - 3;
    return day +
      Math.floor((153 * m + 2) / 5) +
      365 * y +
      Math.floor(y / 4) -
      Math.floor(y / 100) +
      Math.floor(y / 400) -
      32045;
  }

  static julianToJdn(year, month, day) {
    return 367 * year -
      Math.trunc((7 * (year + 5001 + Math.trunc((month - 9) / 7))) / 4) +
      Math.trunc((275 * month) / 9) +
      day +
      1729777;
  }

  static ethiopianToJdn(ethYear, ethMonth, ethDay) {
    return (ETHIOPIAN_EPOCH_JDN + 365) +
      365 * (ethYear - 1) +
      Math.floor(ethYear / 4) +
      30 * (ethMonth - 1) +
      (ethDay - 1);
  }

  static jdnToEthiopian(jdn) {
    const r = (jdn - ETHIOPIAN_EPOCH_JDN) % 1461;
    const n = (r % 365) + 365 * Math.floor(r / 1460);
    const year = 4 * Math.floor((jdn - ETHIOPIAN_EPOCH_JDN) / 1461) +
      Math.floor(r / 365) -
      Math.floor(r / 1460);
    const month = Math.floor(n / 30) + 1;
    const day = (n % 30) + 1;
    const monthMeta = ETHIOPIAN_MONTHS[month - 1] || ETHIOPIAN_MONTHS[0];
    return {
      year,
      month,
      day,
      jdn,
      monthNameAm: monthMeta.am,
      monthNameEn: monthMeta.en,
      formattedAm: `${monthMeta.am} ${day}፣ ${year}`,
      formattedEn: `${monthMeta.en} ${day}, ${year}`
    };
  }

  /**
   * Convert a JS Date (local calendar date) into Ethiopian Date.
   */
  static toEthiopianDate(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    const jdn = this.gregorianToJdn(d.getFullYear(), d.getMonth() + 1, d.getDate());
    return this.jdnToEthiopian(jdn);
  }

  /**
   * Compute Ethiopian Orthodox Easter (Tinsae) JDN for a given Ethiopian Year.
   * Ethiopian Easter falls in Gregorian year G = ethYear + 8 (Julian Computus).
   */
  static getEthiopianEasterJdn(ethYear) {
    const gYear = ethYear + 8;
    const a = gYear % 4;
    const b = gYear % 7;
    const c = gYear % 19;
    const d = (19 * c + 15) % 30;
    const e = (2 * a + 4 * b - d + 34) % 7;
    const month = Math.floor((d + e + 114) / 31); // 3=March, 4=April (Julian)
    const day = ((d + e + 114) % 31) + 1;
    return this.julianToJdn(gYear, month, day);
  }

  static getEthiopianEasterDate(ethYear) {
    return this.jdnToEthiopian(this.getEthiopianEasterJdn(ethYear));
  }

  /**
   * Resolve today's commemorations (annual feasts prioritized + 30-day monthly cycle).
   * Applies Genna leap-year rule (Tahsas 28 -> 4-29 when ethYear % 4 === 0).
   */
  static getDailyCommemorations(ethDate) {
    const effectiveKey = (ethDate.month === 4 && ethDate.day === 28 && ethDate.year % 4 === 0)
      ? '4-29'
      : `${ethDate.month}-${ethDate.day}`;

    const annualRaw = ETHIOPIAN_ANNUAL_FEASTS.get(effectiveKey) || [];
    const monthlyRaw = ETHIOPIAN_MONTHLY_COMMEMORATIONS.get(ethDate.day) || [];

    const annual = annualRaw.map(item => ({ ...item, isAnnualFeast: true }));
    const monthly = monthlyRaw.map(item => ({ ...item, isAnnualFeast: false }));

    const merged = [...annual];
    const seenAm = new Set(annual.map(a => a.am));
    for (const m of monthly) {
      if (!seenAm.has(m.am)) {
        seenAm.add(m.am);
        merged.push(m);
      }
    }
    return merged;
  }

  /**
   * Resolve active Ethiopian Orthodox Liturgical Season (movable Easter-cycle + fixed).
   */
  static getLiturgicalSeason(date = new Date(), ethDateInput = null) {
    const ethDate = ethDateInput || this.toEthiopianDate(date);
    const jdn = ethDate.jdn || this.ethiopianToJdn(ethDate.year, ethDate.month, ethDate.day);
    const easterJdn = this.getEthiopianEasterJdn(ethDate.year);
    const offset = jdn - easterJdn;

    // 1. Movable Easter-cycle seasons (highest liturgical priority)
    if (offset >= -69 && offset <= -67) {
      return {
        id: 'tsome_nenewe',
        nameAm: 'ጾመ ነነዌ',
        nameEn: 'Tsome Nenewe (Fast of Nineveh)',
        keywords: ['ነነዌ', 'ንስሐ', 'nenewe', 'nisiha', 'repentance', 'fast']
      };
    }
    if (offset >= -55 && offset <= -8) {
      return {
        id: 'abiy_tsom',
        nameAm: 'ዐቢይ ጾም (ጾመ ሁዳዴ)',
        nameEn: 'Abiy Tsom (Great Lent)',
        keywords: ['ዐቢይ ጾም', 'ጾም', 'ሁዳዴ', 'ንስሐ', 'abiy tsom', 'lent', 'nisiha', 'begena', 'hudade']
      };
    }
    if (offset === -7) {
      return {
        id: 'hosaena',
        nameAm: 'ሆሣዕና',
        nameEn: 'Hosaena (Palm Sunday)',
        keywords: ['ሆሣዕና', 'ሆሳዕና', 'hosaena', 'hosanna', 'palm']
      };
    }
    if (offset >= -6 && offset <= -1) {
      return {
        id: 'himamat',
        nameAm: offset === -2 ? 'ስቅለት (ሕማማት)' : 'ሰሙነ ሕማማት',
        nameEn: offset === -2 ? 'Siklet (Good Friday)' : 'Himamat (Holy Week)',
        keywords: ['ሕማማት', 'ስቅለት', 'መስቀል', 'ንስሐ', 'himamat', 'siklet', 'passion', 'cross']
      };
    }
    if (offset >= 0 && offset <= 38) {
      return {
        id: 'tinsae',
        nameAm: 'ትንሣኤ',
        nameEn: 'Tinsae (Eastertide)',
        keywords: ['ትንሣኤ', 'ትንሳኤ', 'ፋሲካ', 'tinsae', 'easter', 'fasika', 'resurrection']
      };
    }
    if (offset >= 39 && offset <= 48) {
      return {
        id: 'erget',
        nameAm: 'ዕርገት',
        nameEn: 'Erget (Ascension)',
        keywords: ['ዕርገት', 'እርገት', 'ትንሣኤ', 'erget', 'ascension']
      };
    }
    if (offset >= 49 && offset <= 55) {
      return {
        id: 'peraklitos',
        nameAm: 'ጰራቅሊጦስ',
        nameEn: 'Peraklitos (Pentecost)',
        keywords: ['ጰራቅሊጦስ', 'መንፈስ ቅዱስ', 'peraklitos', 'pentecost']
      };
    }

    // 2. Fixed Ethiopian calendar seasons
    const m = ethDate.month;
    const d = ethDate.day;
    const gennaDay = (ethDate.year % 4 === 0) ? 28 : 29;

    if (m === 1 && d <= 9) {
      return {
        id: 'enkutatash',
        nameAm: 'ዘመን መለወጫ (እንቁጣጣሽ)',
        nameEn: 'Enkutatash (New Year)',
        keywords: ['እንቁጣጣሽ', 'አዲስ ዓመት', 'enkutatash', 'new year']
      };
    }
    if (m === 1 && d >= 10 && d <= 25) {
      return {
        id: 'meskel',
        nameAm: 'መስቀል',
        nameEn: 'Meskel (Finding of the True Cross)',
        keywords: ['መስቀል', 'ደመራ', 'meskel', 'cross']
      };
    }
    if ((m === 1 && d >= 26) || m === 2 || (m === 3 && d <= 5)) {
      return {
        id: 'zemene_tsige',
        nameAm: 'ወርኃ ጽጌ',
        nameEn: 'Zemene Tsige (Season of the Flower)',
        keywords: ['ጽጌ', 'ማርያም', 'ድንግል', 'tsige', 'zemene tsige', 'mariam', 'flower']
      };
    }
    if ((m === 3 && d >= 15) || (m === 4 && d < gennaDay)) {
      return {
        id: 'tsome_nebiyat',
        nameAm: 'ጾመ ነቢያት',
        nameEn: 'Tsome Nebiyat (Advent Fast)',
        keywords: ['ጾመ ነቢያት', 'ነቢያት', 'ልደት', 'ገና', 'advent', 'tsome nebiyat', 'genna', 'christmas']
      };
    }
    if ((m === 4 && d >= gennaDay) || (m === 5 && d <= 9)) {
      return {
        id: 'gena',
        nameAm: 'በዓለ ልደት (ገና)',
        nameEn: 'Gena / Lideta (Nativity)',
        keywords: ['ገና', 'ልደት', 'ቤተልሔም', 'gena', 'genna', 'ledet', 'christmas']
      };
    }
    if (m === 5 && d >= 10 && d <= 15) {
      return {
        id: 'timket',
        nameAm: 'ጥምቀት',
        nameEn: 'Timket (Epiphany)',
        keywords: ['ጥምቀት', 'ከተራ', 'ዮርዳኖስ', 'timket', 'epiphany']
      };
    }
    if (m === 12 && d >= 1 && d <= 16) {
      return {
        id: 'filseta',
        nameAm: 'ጾመ ፍልሰታ',
        nameEn: 'Tsome Filseta (Assumption Fast)',
        keywords: ['ፍልሰታ', 'ማርያም', 'ኪዳነ ምሕረት', 'filseta', 'mariam']
      };
    }
    if (m === 11 || m === 12) {
      return {
        id: 'kiremt',
        nameAm: 'ክረምት',
        nameEn: 'Kiremt',
        keywords: ['ክረምት', 'kiremt', 'ምስጋና', 'misgana']
      };
    }

    return {
      id: 'year_round',
      nameAm: 'ዘወትር',
      nameEn: 'Year-Round (ዘወትር)',
      keywords: ['ምስጋና', 'ውዳሴ', 'misgana', 'praise', 'year-round']
    };
  }

  /**
   * Combined cultural context honoring optional Admin overrides in siteConfig.
   */
  static getCulturalContext(date = new Date(), siteConfig = null) {
    const ethDate = this.toEthiopianDate(date);
    const commemorations = this.getDailyCommemorations(ethDate);
    let primarySaint = commemorations[0] || {
      am: 'ዕለተ ዘወትር',
      en: 'Daily Devotion',
      category: 'general',
      keywords: ['ምስጋና', 'misgana'],
      isAnnualFeast: false
    };

    if (siteConfig && typeof siteConfig.saintOverride === 'string' && siteConfig.saintOverride.trim()) {
      const ov = siteConfig.saintOverride.trim();
      primarySaint = {
        am: ov,
        en: ov,
        category: 'override',
        keywords: ov.toLowerCase().split(/[\s,/•]+/).filter(Boolean),
        isAnnualFeast: true,
        isOverride: true
      };
    }

    let season = this.getLiturgicalSeason(date, ethDate);
    if (siteConfig && typeof siteConfig.liturgicalSeasonOverride === 'string' && siteConfig.liturgicalSeasonOverride.trim()) {
      const ovSeason = siteConfig.liturgicalSeasonOverride.trim();
      season = {
        id: 'admin_override',
        nameAm: ovSeason,
        nameEn: ovSeason,
        keywords: ovSeason.toLowerCase().split(/[\s,/()•]+/).filter(Boolean),
        isOverride: true
      };
    }

    return {
      ethDate,
      commemorations,
      primarySaint,
      season,
      hasAnnualFeast: commemorations.some(c => c.isAnnualFeast)
    };
  }
}
