/**
 * IFCT 2017 and the Indian dish recipes must give exactly what the PHP API gave:
 * every dish's calculated values, IFCT foods, name search and dish matching.
 * Fixture produced by the PHP sources: test/fixtures/indian-sources-parity.json.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Ifct, IndianDishes } from './indian-sources';
import * as Matching from './matching';

// PHP encodes an empty map as [] (it has one array type); TypeScript uses {}.
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../test/fixtures/indian-sources-parity.json'), 'utf8'), (key, value) =>
  key === 'micronutrients' && Array.isArray(value) && !value.length ? {} : value,
);

describe('Indian sources parity with PHP', () => {
  it('has every recipe', () => expect(IndianDishes.all().map((d) => d.id).sort()).toEqual(Object.keys(fx.dishes).sort()));

  it.each(Object.keys(fx.dishes))('dish %s', (id) => {
    expect(IndianDishes.map(IndianDishes.find(id)!).values).toEqual(fx.dishes[id]);
  });

  it.each(Object.keys(fx.ifct))('IFCT %s', (code) => {
    expect(Ifct.map(Ifct.find(code)!).values).toEqual(fx.ifct[code]);
  });

  it.each(Object.keys(fx.search))('search "%s"', (name) => {
    const q = Matching.cleanName(name);
    expect({
      dishes: IndianDishes.search(q).map((d) => [d.id, d.matchName]),
      ifct: Ifct.search(q).map((f) => [f.code, f.matchName]),
      dishWords: IndianDishes.dishWords(name),
    }).toEqual(fx.search[name]);
    if (fx.sameDish[name]) expect(IndianDishes.sameDish(name, IndianDishes.search(q)[0].matchName)).toEqual(fx.sameDish[name]);
  });

  it('lists ingredients heaviest first', () => expect(IndianDishes.ingredientsText(IndianDishes.find('chicken-biryani')!)).toBe(fx.ingredients));
});
