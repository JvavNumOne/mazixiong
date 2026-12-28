import { readFileSync } from 'node:fs';
import { uniqueOccurrence } from '../public/book-hooks.js';
import { syncBookRelations } from '../public/library-data.js';
import { emptyStoryMap } from '../public/story-map-data.js';

// Only the first chapter of these bundled classics enters the writing desk.
// Each ending begins at a unique phrase in the source, including its indentation.
const samples = {
  xiyouji: {
    genre: '神魔小说', demoJacket: 'harbor', ending: '猴王聽說，滿心歡喜，朝上叩頭道',
    premise: '花果山的石猴闯水帘洞做了猴王。一次宴饮中，他忽然想到自己总有一死，便独自渡海寻访长生之道。',
    world: '天地分为四大部洲。世间生灵受阎王管辖，佛、仙、神圣却能躲过轮回。',
    chapterWorld: '猴王浮海过南赡部洲，再渡西海，到西牛贺洲才寻到祖师洞府。',
    plots: ['成长试炼', '从称呼变起'],
    cast: [
      ['美猴王', '仙石所生，出海寻仙求道', '好胜敢闯，拜师时却肯俯首听教。'],
      ['通背猿猴', '花果山群猴中的长者', '见多识广，懂得猴王的忧虑。'],
      ['菩提祖师', '三星洞中传道的祖师', '细问来历，从猴王的形貌中取姓。'],
    ],
    ties: [
      ['通背猿猴', '美猴王', '指点迷津', '说破谁能免于轮回，引出猴王渡海。'],
      ['菩提祖师', '美猴王', '师徒', '听说石中出世，便替他取姓。'],
    ],
    stops: [
      ['水帘洞', '花果山瀑布后的一处石洞。', '飞身穿瀑', '美猴王探明水帘后另有天地，领群猴入洞。', '众猴拜王', '群猴依约推举石猴为王。'],
      ['花果山', '东胜神洲傲来国海中的仙山。', '宴中落泪', '美猴王为生死无常落泪，通背猿猴说起长生之道。', '结筏出海', '猴王辞别猴群，独自去寻仙。'],
      ['斜月三星洞', '灵台方寸山上的洞府。', '祖师问姓', '菩提祖师问美猴王父母是谁，又让他走上几步。', '取姓赐名', '从猢狲二字中取出一个孙姓，再按师门辈分起名。'],
    ],
    hooks: [
      ['长生之愿', '猴王肯离开洞天福地，所求的本事究竟是什么？', '學一個不老長生，常躲過閻君之難'],
      ['有姓还需有名', '从仙石中出生的猴王第一次有了姓氏。', '教你姓『孫』罷。'],
    ],
  },
  sanguoyanyi: {
    genre: '历史演义', demoJacket: 'palace', ending: '三人飛馬引軍而出',
    premise: '黄巾起事，涿郡招募义兵。刘备、关羽、张飞在桃园立誓共扶汉室，率乡勇出战。',
    world: '东汉末年，黄巾军四起。地方官府自行招兵，朝中宦官却能左右前线将帅的去留。',
    chapterWorld: '三兄弟虽已招得义兵、屡次破敌，仍无朝廷授予的官职。',
    plots: ['当众立约', '并肩作战'],
    cast: [
      ['刘备', '汉室宗亲，想招募乡勇平乱', '喜怒不形于色，能劝住冲动的同伴。'],
      ['关羽', '投军途中遇见刘备的壮士', '重义果断，善于审时度势。'],
      ['张飞', '涿郡庄主，愿出资起兵', '快人快语，见不平就要拔刀。'],
    ],
    ties: [
      ['刘备', '关羽', '结义兄弟', '刘备为长，关羽次之，两人在村店相识。'],
      ['张飞', '刘备', '出资相助', '张飞听刘备叹息，愿出家财招兵。'],
      ['关羽', '张飞', '并肩迎敌', '大兴山前各斩一将，助义兵取胜。'],
    ],
    stops: [
      ['涿郡村店', '招军榜文附近的酒家。', '同席议兵', '刘备与张飞饮酒，恰遇要去投军的关羽。', '三人相识', '从一声长叹写到三人同心。'],
      ['桃园', '张飞庄后的园子，桃花正盛。', '焚香结义', '刘备、关羽、张飞对天地立誓，排定长幼。', '招募乡勇', '商人赠马赠铁，义兵有了兵器。'],
      ['山冈', '回涿郡途中，可俯瞰交战的两军。', '闻声望阵', '刘备带关羽、张飞登高，认出张角的大旗。', '驰援汉军', '三兄弟在归途中再度迎战黄巾军。'],
    ],
    hooks: [
      ['招兵的难处', '刘备独力难支，得人相助后便能募兵。', '恨力不能，故長歎耳', '得三百餘人，就桃園中痛飲一醉'],
      ['桃园誓言', '日后的生死抉择将考验三人的誓言。', '不求同年同月同日生，但願同年同月同日死'],
    ],
  },
  shuihuzhuan: {
    genre: '英雄传奇', demoJacket: 'village', ending: '　　那一聲響亮過處',
    premise: '洪太尉奉旨上龙虎山请天师消灾，一番周折后却执意打开封禁已久的伏魔殿。',
    world: '北宋仁宗年间瘟疫流行，朝廷遣使请天师祈禳。龙虎山上清宫镇着历代天师封印的魔君。',
    chapterWorld: '伏魔殿的门上层层加封，每代天师都要再添一道封皮。',
    plots: ['禁忌规则', '预言被误读'],
    cast: [
      ['洪太尉', '奉旨请天师的朝廷使臣洪信', '仗势好强，偏要亲眼看个究竟。'],
      ['张天师', '受请入京祈禳的天师', '以牧童模样现身，早已知晓来意。'],
      ['住持真人', '掌管上清宫的道长', '谨守旧规，面对权势再三苦劝。'],
    ],
    ties: [
      ['洪太尉', '张天师', '奉旨寻访', '山路上迎面相逢，却没认出天师。'],
      ['住持真人', '洪太尉', '劝阻', '说明伏魔殿封禁缘由，请他收回成命。'],
    ],
    stops: [
      ['龙虎山', '山路崎岖，林深兽出。', '牧童横笛', '洪太尉遇见骑牛的张天师，只当他是牧童。', '失之交臂', '牧童劝来客下山。'],
      ['上清宫', '龙虎山中接待天使的道观。', '道破身份', '住持真人听洪太尉讲述山中遭遇，说出牧童的身份。', '游观生疑', '洪太尉在宫中游览，留意到一座封闭的殿堂。'],
      ['伏魔殿', '封条重叠，石龟背着镇魔碑。', '遇洪而开', '洪太尉不听住持真人劝告，命人掘碑。', '揭开石板', '地穴深处传来一声巨响，惊动殿中众人。'],
    ],
    hooks: [
      ['识破来意的牧童', '牧童如何知道太尉所求？', '你來此間，莫非要見天師麼？', '太尉可惜錯過，這個牧童，正是天師。'],
      ['碑上四字', '洪信把碑文当作了开禁的许可。', '卻有四個真字大書，鑿著「遇洪而開」'],
    ],
  },
  liaozhai: {
    genre: '文言志怪', demoJacket: 'garden', ending: '又勉勵秀才數語',
    premise: '病中的宋焘被催赴一场奇异的考试。待诸神说出所选官职，他却因牵挂老母请求暂缓赴任。',
    world: '阴间也设考场、选官吏。阳寿有簿可查，神职可以暂由他人代理。',
    chapterWorld: '城隍一职出缺，殿上的神明用一道八字题考察读书人的心性。',
    plots: ['虚实交错', '两难抉择'],
    cast: [
      ['宋焘', '应试的读书人，家有七旬老母', '论善恶重本心，受命时先想到奉养老母。'],
      ['张生', '与宋焘一同应试的长山秀才', '待人亲切，临别赠诗。'],
      ['关帝', '殿上主持考试的神明之一', '体恤孝心，提出两全之策。'],
    ],
    ties: [
      ['宋焘', '张生', '同场应试', '两人肩并肩在檐下答题。'],
      ['关帝', '宋焘', '成全孝心', '提议给宋焘九年时间奉养老母。'],
      ['关帝', '张生', '举荐代任', '提议由张生暂掌城隍印。'],
    ],
    stops: [
      ['宋宅', '宋焘养病的家。', '病中催考', '宋焘见吏役牵马来催，却不知为何有考。', '随吏出门', '病中人上马前往陌生城郭。'],
      ['府衙檐下', '两副几凳，案上备有笔札。', '八字试题', '宋焘与张生并坐，题纸忽从空中落下。', '以心论善恶', '宋焘的一段答语引来诸神称赞。'],
      ['大殿', '诸神列坐，案前可查寿籍。', '请假奉母', '宋焘辞谢即刻赴任，关帝提议由张生暂代。', '九年之约', '九年期满，神明将再来相召。'],
    ],
    hooks: [
      ['有心无心', '用试题引出宋焘评判善恶的尺度。', '一人二人，有心無心。', '有心為善，雖善不賞；無心為惡，雖惡不罰。'],
      ['九年为期', '阴间给出的期限将在阳间得到印证。', '今推仁孝之心，給假九年，及期，當復相召。'],
    ],
  },
};

function settingsFor(id, { cast, ties, stops, chapterWorld }) {
  const characters = cast.map(([name, role, personality], i) => ({ id: id + '-person-' + i, name, role, personality }));
  const ids = new Map(characters.map(person => [person.name, person.id]));
  const relations = ties.map(([from, to, label, detail], i) => ({
    id: id + '-relation-' + i, from: ids.get(from), to: ids.get(to), label, detail,
  }));
  const bible = { characters, relations, locations: [], scenes: [], beats: [], positions: {} };
  stops.forEach(([place, description, scene, detail, beat, action], i) => {
    const location = id + '-place-' + i;
    const sceneId = id + '-scene-' + i;
    bible.locations.push({ id: location, name: place, detail: description });
    bible.scenes.push({ id: sceneId, name: scene, place, location, detail });
    bible.beats.push({ id: id + '-beat-' + i, name: beat, detail: action, scene: sceneId });
  });

  const map = emptyStoryMap();
  map.world = chapterWorld;
  const local = item => ({ ...item, id: item.id + '-local' });
  map.characters = characters.map(person => ({
    ...local(person), bookPersonId: person.id, bookStateOrigin: { status: '', state: '' },
  }));
  map.locations = bible.locations.map(place => ({ ...local(place), bookLocationId: place.id }));
  map.scenes = bible.scenes.map(scene => ({ ...local(scene), bookSceneId: scene.id, location: scene.location + '-local' }));
  map.activeScene = map.scenes.at(-1).id;
  map.beats = bible.beats.map(beat => ({
    ...local(beat), bookBeatId: beat.id, scene: beat.scene + '-local', done: beat.scene + '-local' !== map.activeScene,
  }));
  syncBookRelations({ bible }, map);
  if (map.relations.length !== ties.length) throw new Error('Unresolved relationship in ' + id);
  for (const link of map.relations) link.id = link.bookOrigin.id + '-local';
  return { bible, map };
}

export function createSamples() {
  return Object.entries(samples).map(([classicId, spec]) => {
    const file = new URL('../public/assets/classics/' + classicId + '.json', import.meta.url);
    const { title, author, chapters, source, edition, license } = JSON.parse(readFileSync(file, 'utf8'));
    const first = chapters[0];
    const cut = uniqueOccurrence(first.body, spec.ending);
    const body = first.body.slice(0, cut);
    const demoNext = first.body.slice(cut);
    if (cut < 1 || demoNext.length < 150 || demoNext.length > 300) throw new Error('Check ending of ' + title);

    const id = 'sample-' + classicId;
    const chapterId = id + '-1';
    const { genre, demoJacket, premise, world, plots } = spec;
    const { bible, map } = settingsFor(id, spec);
    const anchor = quote => {
      const start = uniqueOccurrence(body, quote);
      if (start < 0) throw new Error('Check quotation in ' + title + ' ' + quote);
      return { chapterId, start, quote };
    };
    const hooks = spec.hooks.map(([name, note, quote, payoff], i) => ({
      id: id + '-hook-' + i, title: name, note, origin: anchor(quote), ...(payoff && { payoff: anchor(payoff) }),
    }));
    return {
      id, classicId, title, author, demoCredit: { source, edition, license }, genre, demoJacket, premise, world, bible, hooks,
      active: chapterId, useKnowledge: false, speed: 'normal',
      chapters: [{ id: chapterId, title: first.title, body, demoNext, prompt: '', plots: [...plots], map }],
    };
  });
}
