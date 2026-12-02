// Development helper: fills the local database with random test documents.
// Only loaded in dev mode, call `window.seedTestData(50)` in the browser console.
import { fakerDE_AT as faker } from '@faker-js/faker';
import dayjs from 'dayjs';
import { nanoid } from 'nanoid';

import { GROUP, INVOICE, OFFER, POSITION, UNITS } from '../database/constants';
import { db } from '../database/db';
import { calculateAmount, createEmptyDocument } from '../database/documents';

const randomPosition = () => ({
  id: nanoid(),
  type: faker.helpers.arrayElement([GROUP, ...Array(5).fill(POSITION)]),
  title: faker.commerce.productName(),
  price: faker.number.float({ min: 1, max: 1000, fractionDigits: 2 }),
  amount: faker.number.int({ min: 1, max: 5 }),
  unit: faker.helpers.arrayElement(UNITS),
  text: faker.helpers.arrayElement([faker.lorem.sentence(), '']),
  alternatives: Array.from(
    { length: faker.number.int({ min: 0, max: 2 }) },
    (_, index) => ({
      id: nanoid(),
      pos: `${index + 1}`,
      title: faker.commerce.productName(),
      price: faker.number.float({ min: 1, max: 1000, fractionDigits: 2 }),
      amount: faker.number.int({ min: 1, max: 5 }),
      unit: faker.helpers.arrayElement(UNITS),
      text: faker.helpers.arrayElement([faker.lorem.sentence(), '']),
    }),
  ),
});

// numbers positions like the editor does: "1." for groups, "1.1" below
const numberPositions = (positions) => {
  const hasGroups = positions.some((p) => p.type === GROUP);
  let group = 0;
  let sub = 0;
  return positions.map((p) => {
    if (!hasGroups) {
      group += 1;
      return { ...p, pos: `${group}.` };
    }
    if (p.type === GROUP) {
      group += 1;
      sub = 0;
      return { ...p, pos: `${group}.` };
    }
    sub += 1;
    return { ...p, pos: `${group}.${sub}` };
  });
};

export const createFakeDocument = () => {
  const type = faker.helpers.arrayElement([INVOICE, OFFER]);
  const raw = Array.from(
    { length: faker.number.int({ min: 1, max: 20 }) },
    randomPosition,
  );
  // if there are groups, the first entry must be a group
  if (raw.some((p) => p.type === GROUP)) raw[0] = { ...raw[0], type: GROUP };
  const positions = numberPositions(raw);

  return {
    ...createEmptyDocument(type),
    documentId: `${faker.number.int({ min: 100000, max: 999999 })}`,
    date: dayjs(
      faker.date.between({ from: '2019-01-01', to: new Date() }),
    ).unix(),
    customer: {
      name: faker.person.fullName(),
      address: `${faker.location.streetAddress()}\n${faker.location.zipCode('####')} ${faker.location.city()}`,
    },
    subject: faker.commerce.productName(),
    headerText: faker.lorem.sentences({ min: 1, max: 3 }),
    positions,
    amount: calculateAmount(positions),
  };
};

export const seedTestData = async (count = 50) => {
  await db.documents.bulkAdd(Array.from({ length: count }, createFakeDocument));
  window.location.reload();
};
