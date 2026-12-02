import React from 'react';

import { Draggable } from '@hello-pangea/dnd';

import PositionContainer from '../../PositionContainer';

import styles from './PositionListItem.module.scss';

const PositionListItem = ({ positionId, index }) => {
  return (
    <Draggable
      key={`positionListItem-${positionId}`}
      draggableId={positionId}
      index={index}
    >
      {(provided, snapshot) => (
        <div
          key={`draggableWrapper-${positionId}`}
          ref={provided.innerRef}
          {...provided.draggableProps}
          {...provided.dragHandleProps}
          tabIndex={-1}
          className={styles.hoverContainer}
        >
          <PositionContainer
            isDragging={snapshot.isDragging}
            positionId={positionId}
          />
        </div>
      )}
    </Draggable>
  );
};

export default React.memo(PositionListItem);
