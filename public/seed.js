export const initialStory = {
  title: '雾港来信',
  world: '雾港是一座以渔业和海上邮路为生的旧城。当地用钟声提示水路，浓雾时钟楼按规矩敲三下。七年前，北岬灯塔曾照向城里，拖船青鱼号同夜失踪。',
  active: 'chapter-one',
  speed: 'slow',
  useKnowledge: true,
  chapters: [
    {
      id: 'chapter-one',
      title: '雾从港口来',
      prompt: '',
      plots: ['氛围铺垫', '暗线伏笔'],
      map: {
        world: '七年前的海难暂时只作为背景。林照已认出寄信人的笔迹，但尚未看到信的内容。',
        activeScene: 'post-office',
        characters: [
          { id: 'lin-zhao', name: '林照', role: '邮局职员，本章视角人物', personality: '观察仔细，习惯先记住细节再开口。谈到哥哥时更克制，想知道信从哪里来。' },
          { id: 'zhou', name: '老周', role: '邮局夜班职员，刚离开柜台', personality: '寡言，常用动作代替答复，收工时总倒扣茶碗。' },
          { id: 'lin-zhou', name: '林舟', role: '林照的哥哥，七年前在海上失踪', personality: '习惯用短句报平安，写「林」字的最后一捺特别短。' },
        ],
        relations: [
          { id: 'sibling-clue', from: 'lin-zhao', to: 'lin-zhou', label: '兄妹，仍在等他的信', detail: '认出字迹让林照怀疑海难另有隐情。' },
          { id: 'workmates', from: 'lin-zhao', to: 'zhou', label: '同事，怀疑他见过来信', detail: '信被压在老周倒扣的茶碗下面。' },
          { id: 'opening-presence', from: 'lin-zhao', to: 'post-office', toKind: 'scene', label: '在此发现信封', detail: '' },
        ],
        scenes: [
          { id: 'post-office', name: '邮局里的信', place: '雾港 · 码头邮局', detail: '凌晨四点之后，柜台的煤油灯还亮着。信封上没有地址，只有林照的名字。' },
          { id: 'pier', name: '雾中的码头', place: '雾港 · 三号码头', detail: '路灯被雾遮住，能听见海水拍打铁栏杆。' },
        ],
        beats: [
          { id: 'letter-arrives', name: '在柜台发现来信', detail: '确认收件人是林照，寄件人的字迹属于七年前失踪的哥哥。', scene: 'post-office', done: true },
          { id: 'follow-the-letter', name: '找出信的来路', detail: '只给一个能被追查的细节，把海难的真相留到后面。', scene: 'post-office', done: false },
        ],
      },
      body: '雾是从凌晨四点开始漫上来的。先是码头尽头那排生锈的铁栏杆，再是沿岸的路灯，最后，连对岸钟楼的影子也被吞了进去。\n\n林照到邮局时，柜台上的煤油灯还亮着。值夜的老周已经走了，只留下一只倒扣的茶碗，和一封被压在下面的信。\n\n信封上没写地址。收件人那一栏，是她自己的名字。\n\n那字迹她认得。只是写信的人，早在七年前就死在了这片海上。',
    },
    { id: 'chapter-two', title: '没有寄件人的信', body: '', prompt: '', plots: [] },
    { id: 'chapter-three', title: '灯塔往事', body: '', prompt: '', plots: [] },
  ],
};

export const sampleSources = [
  {
    id: 'world', title: '雾港世界观.md', enabled: true,
    text: '雾港是靠渔业和海上邮路度日的旧城，冬潮带来低雾。旧钟楼在港口对岸，遇浓雾时只敲三下，提示沿岸渔船避开浅滩。\n\n码头邮局是全城唯一的通宵邮局，林照在这里替找不到地址的信查找收件人。未归档的信件夹在柜台抽屉的薄铁皮下面。\n\n七年前，北岬灯塔按时亮起却照向城内，拖船「青鱼号」当晚没有返回。港务簿把那晚登记为无雾，私人航海日志却提到钟楼敲响了第四下。',
  },
  {
    id: 'characters', title: '人物小传.md', enabled: true,
    text: '林照，二十七岁，在码头邮局值白班。她认得哥哥林舟的字：他的「林」最后一捺总是比别的笔画短。哥哥失踪后，她每周四仍照惯例等一封平安信。\n\n老周，码头邮局的夜班职员。年轻时在北岬灯塔值班，能分辨潮水里隔多远的船铃。他话少，杯盖总倒扣在桌面。\n\n程渡是修钟匠，七年前替港务处修过塔钟。现在他夜里才肯开门，每次说起第四下钟声都会回头看门。',
  },
];
