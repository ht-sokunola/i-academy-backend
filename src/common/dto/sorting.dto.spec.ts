import { sortedBy, type SortOrder } from './sorting.dto';

describe('sortedBy', () => {
  const columns = { name: (order: SortOrder) => ({ name: order }) };
  const then = [{ id: 'asc' }];
  const sorted = (sort?: string) =>
    sortedBy<'name', object>({ sort: sort as 'name' | undefined, order: 'desc' }, columns, then);

  it('puts the asked-for column before the list’s own order', () => {
    expect(sorted('name')).toEqual([{ name: 'desc' }, { id: 'asc' }]);
  });

  it.each([undefined, 'unknown', 'constructor', 'toString', '__proto__'])(
    'keeps the list’s own order for %s',
    (sort) => {
      expect(sorted(sort)).toEqual(then);
    },
  );
});
