use std::cell::RefCell;

use super::{ERR_INVALID_HANDLE, ERR_LIMIT};
use crate::v380::discovery::Discovery;
use crate::v380::session::Session;

const MAX_OBJECTS: usize = 64;
const INDEX_MASK: i32 = 0x00FF_FFFF;

pub(super) enum Object {
    Discovery(Box<Discovery>),
    Session(Box<Session>),
}

struct Slot {
    generation: u8,
    object: Option<Object>,
}

#[derive(Default)]
struct Registry {
    slots: Vec<Slot>,
}

thread_local! {
    static REGISTRY: RefCell<Registry> = RefCell::new(Registry::default());
}

fn handle_of(index: usize, generation: u8) -> i32 {
    ((generation as i32) << 24) | (index as i32 + 1)
}

fn split(handle: i32) -> Option<(usize, u8)> {
    if handle <= 0 {
        return None;
    }
    let index = (handle & INDEX_MASK) as usize;
    let generation = (handle >> 24) as u8;
    (index >= 1 && generation >= 1).then(|| (index - 1, generation))
}

pub(super) fn insert(object: Object) -> i32 {
    REGISTRY.with(|cell| {
        let mut registry = cell.borrow_mut();
        let free = registry.slots.iter().position(|slot| slot.object.is_none());
        let index = match free {
            Some(index) => index,
            None if registry.slots.len() < MAX_OBJECTS => {
                registry.slots.push(Slot { generation: 0, object: None });
                registry.slots.len() - 1
            }
            None => return ERR_LIMIT,
        };
        let slot = &mut registry.slots[index];
        slot.generation = if slot.generation >= 127 { 1 } else { slot.generation + 1 };
        slot.object = Some(object);
        handle_of(index, slot.generation)
    })
}

pub(super) fn with<R>(handle: i32, action: impl FnOnce(&mut Object) -> R) -> Result<R, i32> {
    let (index, generation) = split(handle).ok_or(ERR_INVALID_HANDLE)?;
    REGISTRY.with(|cell| {
        let mut registry = cell.borrow_mut();
        let slot = registry.slots.get_mut(index).ok_or(ERR_INVALID_HANDLE)?;
        if slot.generation != generation {
            return Err(ERR_INVALID_HANDLE);
        }
        let object = slot.object.as_mut().ok_or(ERR_INVALID_HANDLE)?;
        Ok(action(object))
    })
}

pub(super) fn remove(handle: i32) -> Result<Object, i32> {
    let (index, generation) = split(handle).ok_or(ERR_INVALID_HANDLE)?;
    REGISTRY.with(|cell| {
        let mut registry = cell.borrow_mut();
        let slot = registry.slots.get_mut(index).ok_or(ERR_INVALID_HANDLE)?;
        if slot.generation != generation {
            return Err(ERR_INVALID_HANDLE);
        }
        slot.object.take().ok_or(ERR_INVALID_HANDLE)
    })
}

pub(super) fn live_objects() -> usize {
    REGISTRY.with(|cell| cell.borrow().slots.iter().filter(|slot| slot.object.is_some()).count())
}
