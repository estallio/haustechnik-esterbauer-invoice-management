import React from 'react';

import { useSelector } from 'react-redux';

import { selectAlternativeIdsByPositionId } from '../../../../../redux/Alternatives';

import AlternativeListItem from '../AlternativeListItem';

const AlternativeList = ({ positionId }) => {
  const alternativeIds = useSelector((state) =>
    selectAlternativeIdsByPositionId(state, positionId),
  );

  return (
    <>
      {alternativeIds.map((alternativeId) => (
        <AlternativeListItem
          key={`alternativeListItem-${alternativeId}`}
          alternativeId={alternativeId}
        />
      ))}
    </>
  );
};

export default React.memo(AlternativeList);
